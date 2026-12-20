/**
 * Effect SQL over the official SQLite WASM build (`@sqlite.org/sqlite-wasm`), in memory, on the
 * page's own thread. FTS5, JSON and math functions are compiled in.
 *
 * Synchronous, like `@effect/sql-sqlite-node`: one connection behind a one-permit semaphore, with
 * the same `makeSqliteAcquirers` transactions (`BEGIN IMMEDIATE`, savepoints). Nothing persists: a
 * new client starts from an empty database.
 */
import { Context, Effect, Layer, Stream } from "effect";
import { identity } from "effect/Function";
import * as Semaphore from "effect/Semaphore";
import * as Reactivity from "effect/reactivity/Reactivity";
import * as Client from "effect/sql/SqlClient";
import type { Connection } from "effect/sql/SqlConnection";
import { classifySqliteError, SqlError } from "effect/sql/SqlError";
import * as Statement from "effect/sql/Statement";

/** A value SQLite WASM binds to a parameter. */
export type Sqlite3Value = string | number | bigint | Uint8Array | null;

/** The part of a SQLite WASM prepared statement this client uses. */
export interface Sqlite3Statement {
  readonly pointer?: number | undefined;
  readonly columnCount: number;
  bind(values: ReadonlyArray<Sqlite3Value>): unknown;
  step(): boolean;
  get(index: number): unknown;
  get(target: Array<unknown>): Array<unknown>;
  getColumnNames(): Array<string>;
  finalize(): unknown;
}

/** The part of a SQLite WASM `oo1.DB` this client uses. */
export interface Sqlite3Database {
  readonly pointer?: number | undefined;
  exec(sql: string): unknown;
  prepare(sql: string): Sqlite3Statement;
  changes(): number;
  close(): unknown;
}

/** The part of the initialized `@sqlite.org/sqlite-wasm` module this client uses. */
export interface Sqlite3Static {
  readonly oo1: {
    readonly DB: new (options: {
      readonly filename?: string;
      readonly flags?: string;
    }) => Sqlite3Database;
  };
  readonly capi: {
    sqlite3_stmt_readonly(statement: number): number;
    sqlite3_get_autocommit(database: number): number;
    sqlite3_last_insert_rowid(database: number): number | bigint;
  };
}

export interface SqliteWasmOptions {
  readonly sqlite3: Sqlite3Static;
  /** Called after each statement that wrote, with its SQL. */
  readonly onWrite?: ((sql: string) => void) | undefined;
}

export interface SqliteWasmClient extends Client.SqlClient {
  readonly database: Sqlite3Database;
}

export const SqliteWasmClient = Context.Service<SqliteWasmClient>("apps/preview/SqliteWasmClient");

interface WasmConnection extends Connection {
  readonly isTransaction: () => boolean;
}

const classify = (cause: unknown, message: string, operation: string) =>
  classifySqliteError(
    typeof cause === "object" && cause !== null && "resultCode" in cause
      ? Object.assign(cause, { errno: (cause as { readonly resultCode: number }).resultCode })
      : cause,
    { message, operation },
  );

const bindable = (params: ReadonlyArray<unknown>): ReadonlyArray<Sqlite3Value> =>
  params.map((value) =>
    value === undefined
      ? null
      : typeof value === "boolean"
        ? value
          ? 1
          : 0
        : (value as Sqlite3Value),
  );

export const make = (options: SqliteWasmOptions) =>
  Effect.gen(function* () {
    const { sqlite3 } = options;
    const database = yield* Effect.acquireRelease(
      Effect.sync(() => new sqlite3.oo1.DB({ filename: ":memory:", flags: "c" })),
      (opened) => Effect.sync(() => opened.close()),
    );
    database.exec("PRAGMA foreign_keys = ON");
    const pointer = (value: number | undefined) => value ?? 0;

    const run = (sql: string, params: ReadonlyArray<unknown>, values: boolean): Array<unknown> => {
      const statement = database.prepare(sql);
      try {
        if (params.length > 0) statement.bind(bindable(params));
        const rows: Array<unknown> = [];
        const names = statement.columnCount > 0 ? statement.getColumnNames() : [];
        while (statement.step()) {
          if (values) rows.push(statement.get([]));
          else {
            const row: Record<string, unknown> = {};
            names.forEach((name, index) => {
              row[name] = statement.get(index);
            });
            rows.push(row);
          }
        }
        if (
          options.onWrite !== undefined &&
          sqlite3.capi.sqlite3_stmt_readonly(pointer(statement.pointer)) === 0
        )
          options.onWrite(sql);
        return rows;
      } finally {
        statement.finalize();
      }
    };

    const attempt = <A>(work: () => A) =>
      Effect.try({
        try: work,
        catch: (cause) =>
          new SqlError({ reason: classify(cause, "Failed to execute statement", "execute") }),
      });

    const connection = identity<WasmConnection>({
      isTransaction: () => sqlite3.capi.sqlite3_get_autocommit(pointer(database.pointer)) === 0,
      execute: (sql, params, transformRows) =>
        attempt(() => {
          const rows = run(sql, params, false) as Array<never>;
          return transformRows ? transformRows(rows) : rows;
        }),
      executeRaw: (sql, params) => attempt(() => run(sql, params, false)),
      executeValues: (sql, params) =>
        attempt(() => run(sql, params, true) as Array<ReadonlyArray<unknown>>),
      executeValuesUnprepared: (sql, params) =>
        attempt(() => run(sql, params, true) as Array<ReadonlyArray<unknown>>),
      executeUnprepared: (sql, params, transformRows) =>
        attempt(() => {
          const rows = run(sql, params ?? [], false) as Array<never>;
          return transformRows ? transformRows(rows) : rows;
        }),
      executeStream: (sql, params, transformRows) =>
        Stream.unwrap(
          Effect.map(
            attempt(() => {
              const rows = run(sql, params, false) as Array<never>;
              return transformRows ? transformRows(rows) : rows;
            }),
            (rows) => Stream.fromIterable(rows),
          ),
        ),
    });

    const { acquirer, borrower, isTransaction, onCommitFailure, transactionAcquirer } =
      Client.makeSqliteAcquirers({
        connection: Effect.succeed(connection),
        semaphore: yield* Semaphore.make(1),
        isTransaction: (held) => held.isTransaction(),
      });

    const client = yield* Client.make({
      driver: "sqlite-wasm",
      acquirer,
      borrower,
      compiler: Statement.makeCompilerSqlite(),
      transactionAcquirer,
      onCommitFailure,
      isTransaction,
      releaseSavepoint: (name) => `RELEASE SAVEPOINT ${name}`,
      beginTransaction: "BEGIN IMMEDIATE",
      spanAttributes: [["db.system.name", "sqlite"]],
    });
    return Object.assign(client, { database }) as SqliteWasmClient;
  });

export const layer = (
  options: SqliteWasmOptions,
): Layer.Layer<SqliteWasmClient | Client.SqlClient> =>
  Layer.effectContext(
    Effect.map(make(options), (client) =>
      Context.make(SqliteWasmClient, client).pipe(Context.add(Client.SqlClient, client)),
    ),
  ).pipe(Layer.provide(Reactivity.layer));
