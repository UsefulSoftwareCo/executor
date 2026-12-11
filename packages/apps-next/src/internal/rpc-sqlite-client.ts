/**
 * Effect's `SqlClient` over the app's database as the host lends it for one invocation
 * ({@link AppSql}, an RPC stub). Built per invocation with that invocation's stub, so no client
 * ever holds a stub past the call it came with.
 *
 * - One connection, shared through a semaphore as Effect's SQLite clients do: a statement
 *   outside a transaction waits for a transaction in progress instead of reaching the database
 *   (which would wait on the transaction's hold of it forever).
 * - Transactions are pull-based (`AppSql.transact`): the database asks for each command
 *   through a feeder, and the fiber in the transaction answers it. A savepoint is a nested level
 *   (`savepoint`, then `release` or `rollbackTo`): Durable Object SQLite refuses raw
 *   `BEGIN`/`SAVEPOINT`/`COMMIT`/`ROLLBACK`.
 * - A statement's text may hold several statements (a `.sql` migration run as one script): the
 *   database runs them all and returns the last one's rows.
 * - Blobs come back as `Uint8Array`.
 */
import { Effect, Layer, Scope, Semaphore, Stream } from "effect";
import * as Context from "effect/Context";
import * as Reactivity from "effect/reactivity/Reactivity";
import { SqlClient } from "effect/sql";
import type { Connection } from "effect/sql/SqlConnection";
import { classifySqliteError, SqlError } from "effect/sql/SqlError";
import * as Statement from "effect/sql/Statement";
import type {
  AppSql,
  SqlRowResult,
  SqlStatement,
  SqlTxnCommand,
  SqlTxnFeeder,
  SqlTxnOutcome,
  SqlValue,
} from "../contract.ts";

export interface RpcSqliteOptions {
  readonly db: AppSql;
  /**
   * Makes the feeder the database pulls a transaction's commands from. Across Workers RPC it
   * must be an `RpcTarget` whose `next` calls `pull`; in a test with no RPC, any object.
   */
  readonly makeFeeder: (
    pull: (previous: SqlTxnOutcome | null) => Promise<SqlTxnCommand>,
  ) => SqlTxnFeeder;
  /** Called with every statement that ran and what it returned (in a transaction too). */
  readonly onStatement?: ((sql: string, result: SqlRowResult) => void) | undefined;
}

/** The client, and statements run together in one round trip (atomic outside a transaction). */
export interface RpcSqlite {
  readonly client: SqlClient.SqlClient;
  readonly batch: (
    statements: ReadonlyArray<SqlStatement>,
  ) => Effect.Effect<ReadonlyArray<SqlRowResult>, SqlError>;
}

const RpcTransaction = Context.Service<
  SqlClient.TransactionConnection,
  SqlClient.TransactionConnection.Service
>("apps/internal/rpc-sqlite-client/Transaction");

const sqlError = (cause: unknown, operation: string) =>
  new SqlError({
    reason: classifySqliteError(cause, {
      message: operation === "execute" ? "Failed to execute statement" : `Failed ${operation}`,
      operation,
    }),
  });

const failureError = (error: { readonly name: string; readonly message: string }) => {
  const cause = new Error(error.message);
  cause.name = error.name;
  return cause;
};

const value = (cell: SqlValue): unknown =>
  cell instanceof ArrayBuffer ? new Uint8Array(cell) : cell;

const objects = (result: SqlRowResult): Array<Record<string, unknown>> =>
  result.rows.map((row) => {
    const object: Record<string, unknown> = {};
    for (let i = 0; i < result.columns.length; i++) object[result.columns[i]!] = value(row[i]!);
    return object;
  });

const values = (result: SqlRowResult): Array<Array<unknown>> =>
  result.rows.map((row) => row.map(value));

/** One statement's runner: plain (`db.exec`) or inside a transaction (through its feeder). */
type Run = (statement: SqlStatement) => Effect.Effect<SqlRowResult, SqlError>;

const connectionOver = (run: Run): Connection => {
  const rows = (
    sql: string,
    params: ReadonlyArray<unknown>,
    transformRows: (<A extends object>(row: ReadonlyArray<A>) => ReadonlyArray<A>) | undefined,
  ) =>
    Effect.map(run({ sql, params: params as ReadonlyArray<SqlValue> }), (result) =>
      transformRows ? transformRows(objects(result)) : objects(result),
    );
  const raw = (sql: string, params: ReadonlyArray<unknown>) =>
    Effect.map(run({ sql, params: params as ReadonlyArray<SqlValue> }), values);
  return {
    execute: rows,
    executeUnprepared: rows,
    executeRaw: (sql, params) =>
      Effect.map(run({ sql, params: params as ReadonlyArray<SqlValue> }), objects),
    executeValues: raw,
    executeValuesUnprepared: raw,
    executeStream: (sql, params, transformRows) =>
      Stream.unwrap(
        Effect.map(rows(sql, params, transformRows), (all) => Stream.fromIterable(all)),
      ),
  };
};

interface TransactionConnection extends Connection {
  readonly begin: Effect.Effect<void, SqlError>;
  readonly savepoint: (id: number) => Effect.Effect<void, SqlError>;
  readonly release: (id: number) => Effect.Effect<void, SqlError>;
  readonly rollbackTo: (id: number) => Effect.Effect<void, SqlError>;
  readonly commit: Effect.Effect<void, SqlError>;
  readonly rollback: Effect.Effect<void, SqlError>;
  readonly batch: (
    statements: ReadonlyArray<SqlStatement>,
  ) => Effect.Effect<ReadonlyArray<SqlRowResult>, SqlError>;
}

/**
 * One top-level transaction: `db.transact` runs while the fiber sends commands. The database
 * pulls (`next`) with the previous command's outcome and waits for the next command; `send`
 * hands it one and waits for that outcome, or for the transaction to end.
 */
const makeTransaction = (options: RpcSqliteOptions): TransactionConnection => {
  let done: Promise<"committed" | "rolledBack"> | undefined;
  let ended: { readonly error: unknown } | undefined;
  /** The database's pull waiting for a command. */
  let waiting: ((command: SqlTxnCommand) => void) | undefined;
  /** A command sent before the database pulled. */
  let queued: SqlTxnCommand | undefined;
  /** The fiber waiting for the outcome of the command it sent last. */
  let awaiting: ((outcome: SqlTxnOutcome | null) => void) | undefined;
  /** Commands go one at a time: forked fibers in one transaction take turns. */
  let turn: Promise<void> = Promise.resolve();
  /** Levels by savepoint id: a level `rollbackTo` ended needs no `release`. */
  const rolledBack = new Set<number>();

  const feeder = options.makeFeeder((previous) => {
    const resolve = awaiting;
    awaiting = undefined;
    resolve?.(previous);
    if (queued !== undefined) {
      const command = queued;
      queued = undefined;
      return Promise.resolve(command);
    }
    return new Promise<SqlTxnCommand>((resolve) => {
      waiting = resolve;
    });
  });

  const hand = (command: SqlTxnCommand) => {
    const pull = waiting;
    waiting = undefined;
    if (pull === undefined) queued = command;
    else pull(command);
  };

  /** Send a command and wait for its outcome (`null` when the transaction ended with it). */
  const send = (command: SqlTxnCommand): Promise<SqlTxnOutcome | null> => {
    const sent = turn.then(
      () =>
        new Promise<SqlTxnOutcome | null>((resolve, reject) => {
          if (ended !== undefined) return reject(ended.error);
          awaiting = resolve;
          done?.then(
            () => resolve(null),
            (error: unknown) => reject(error),
          );
          hand(command);
        }),
    );
    turn = sent.then(
      () => undefined,
      () => undefined,
    );
    return sent;
  };

  const control = (operation: string, command: SqlTxnCommand) =>
    Effect.tryPromise({
      try: () => send(command),
      catch: (cause) => sqlError(cause, operation),
    }).pipe(
      Effect.flatMap((outcome) =>
        outcome === null || outcome.ok
          ? Effect.void
          : Effect.fail(sqlError(failureError(outcome.error), operation)),
      ),
    );

  const statement = <A>(command: SqlTxnCommand) =>
    Effect.tryPromise({
      try: () => send(command),
      catch: (cause) => sqlError(cause, "execute"),
    }).pipe(
      Effect.flatMap((outcome) =>
        outcome === null
          ? Effect.fail(sqlError(new Error("The transaction has already ended"), "execute"))
          : outcome.ok
            ? Effect.succeed(outcome.value as A)
            : Effect.fail(sqlError(failureError(outcome.error), "execute")),
      ),
    );

  const run: Run = (one) =>
    Effect.tap(statement<SqlRowResult>({ op: "exec", statement: one }), (result) =>
      Effect.sync(() => options.onStatement?.(one.sql, result)),
    );

  /** The end of the transaction, once the database has ended it. */
  const finish = (operation: string, command: SqlTxnCommand) =>
    Effect.tryPromise({
      try: async () => {
        hand(command);
        await done;
      },
      catch: (cause) => sqlError(cause, operation),
    });

  return {
    ...connectionOver(run),
    begin: Effect.tryPromise({
      try: () =>
        new Promise<void>((resolve, reject) => {
          awaiting = () => resolve();
          done = options.db.transact(feeder);
          done.then(
            () => {
              ended = { error: new Error("The transaction has ended") };
            },
            (error: unknown) => {
              ended = { error };
              reject(error);
            },
          );
        }),
      catch: (cause) => sqlError(cause, "transaction"),
    }),
    savepoint: (id) =>
      Effect.andThen(
        Effect.sync(() => rolledBack.delete(id)),
        control("savepoint", { op: "savepoint" }),
      ),
    // external: Effect builds the release before the rollback it follows has run, so the check waits until it runs.
    release: (id) =>
      Effect.suspend(() =>
        rolledBack.delete(id) ? Effect.void : control("release savepoint", { op: "release" }),
      ),
    rollbackTo: (id) =>
      Effect.andThen(
        control("rollback to savepoint", { op: "rollbackTo" }),
        Effect.sync(() => rolledBack.add(id)),
      ),
    commit: finish("commit", { op: "commit" }),
    rollback: finish("rollback", { op: "rollback" }),
    batch: (statements) =>
      Effect.tap(statement<ReadonlyArray<SqlRowResult>>({ op: "batch", statements }), (results) =>
        Effect.sync(() =>
          results.forEach((result, i) => options.onStatement?.(statements[i]!.sql, result)),
        ),
      ),
  };
};

export const make = (
  options: RpcSqliteOptions,
): Effect.Effect<RpcSqlite, never, Scope.Scope | Reactivity.Reactivity> =>
  Effect.gen(function* () {
    const semaphore = yield* Semaphore.make(1);
    const plainRun: Run = (one) =>
      Effect.tryPromise({
        try: () => options.db.exec(one),
        catch: (cause) => sqlError(cause, "execute"),
      }).pipe(Effect.tap((result) => Effect.sync(() => options.onStatement?.(one.sql, result))));
    const connection = connectionOver(plainRun);
    const lease = Effect.acquireRelease(semaphore.take(1), () => semaphore.release(1), {
      interruptible: true,
    });
    const spanAttributes: ReadonlyArray<readonly [string, unknown]> = [
      ["db.system.name", "sqlite"],
    ];
    const client = yield* SqlClient.make({
      driver: "sqlite-rpc",
      acquirer: Effect.as(lease, connection),
      borrower: (f) => semaphore.withPermit(f(connection)),
      compiler: Statement.makeCompilerSqlite(),
      transactionService: RpcTransaction,
      spanAttributes,
    });
    const withTransaction = SqlClient.makeWithTransaction<
      SqlClient.TransactionConnection,
      TransactionConnection
    >({
      transactionService: RpcTransaction as never,
      spanAttributes,
      acquireConnection: (restore) => Effect.as(restore(lease), makeTransaction(options)),
      begin: (conn) => conn.begin,
      savepoint: (conn, id) => conn.savepoint(id),
      releaseSavepoint: (conn, id) => conn.release(id),
      commit: (conn) => conn.commit,
      rollback: (conn) => conn.rollback,
      rollbackSavepoint: (conn, id) => conn.rollbackTo(id),
    });
    const batch: RpcSqlite["batch"] = (statements) =>
      Effect.flatMap(Effect.serviceOption(RpcTransaction), (transaction) =>
        transaction._tag === "Some"
          ? (transaction.value[0] as unknown as TransactionConnection).batch(statements)
          : semaphore.withPermit(
              Effect.tryPromise({
                try: () => options.db.batch(statements),
                catch: (cause) => sqlError(cause, "execute"),
              }).pipe(
                Effect.tap((results) =>
                  Effect.sync(() =>
                    results.forEach((result, i) =>
                      options.onStatement?.(statements[i]!.sql, result),
                    ),
                  ),
                ),
              ),
            ),
      );
    return {
      client: Object.assign(client, { withTransaction }) as SqlClient.SqlClient,
      batch,
    };
  });

/** A layer of the client alone. */
export const layer = (options: RpcSqliteOptions): Layer.Layer<SqlClient.SqlClient> =>
  Layer.effect(
    SqlClient.SqlClient,
    Effect.map(make(options), ({ client }) => client),
  ).pipe(Layer.provide(Reactivity.layer));

/** A database that refuses every statement: `describe()` runs without one. */
export const noDatabase: AppSql = {
  exec: () => Promise.reject(new Error("describe() runs without a database")),
  batch: () => Promise.reject(new Error("describe() runs without a database")),
  transact: () => Promise.reject(new Error("describe() runs without a database")),
  readOnly: () => Promise.reject(new Error("describe() runs without a database")),
  databaseSize: () => Promise.resolve(0),
};
