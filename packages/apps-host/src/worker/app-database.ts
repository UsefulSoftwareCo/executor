// external: Workers RPC refuses a facet stub as a call argument (DataCloneError) and an RpcTarget in a Worker Loader env, so the app reaches its database only through a per-invocation RpcTarget passed to each method.
// external: storage.transaction(async) holds the object's input gate, so a call into the object from inside a transaction waits until Cloudflare resets the object; transactions here pull each command from the app instead.
import { DurableObject, RpcTarget } from "cloudflare:workers";
import type {
  AppInvocation,
  AppSql,
  CallReport,
  QueryRequest,
  QueryResult,
  Result,
  SqlFailure,
  SqlRowResult,
  SqlStatement,
  SqlTxnCommand,
  SqlTxnFeeder,
  SqlTxnOutcome,
  SqlValue,
} from "../../../apps-next/src/contract.ts";
import { type QueryStorage, readOnlyQuery } from "../../../apps-next/src/internal/query.ts";

export const APP_DATABASE_FACET = "app";

// external: Cloudflare resets an object whose input gate stays shut for 30 s, so an idle transaction is rolled back well before.
export const IDLE_TIMEOUT_MS = 10_000;
// external: the same 30 s reset counts from the transaction's start, so a transaction fed a command every few seconds is rolled back before it too.
export const TRANSACTION_LIFETIME_MS = 20_000;

const binding = (value: SqlValue): unknown =>
  value instanceof Uint8Array
    ? value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)
    : value;

const cell = (value: unknown): SqlValue =>
  value instanceof ArrayBuffer ? new Uint8Array(value) : (value as SqlValue);

export const MAX_RESULT_ROWS = 100_000;
export const MAX_RESULT_BYTES = 16 * 1024 * 1024;
export const MAX_BATCH_STATEMENTS = 2_000;
export const MAX_SAVEPOINT_DEPTH = 32;

export class SqlResultRefused extends Error {
  override readonly name = "SqlResultRefused";
}

interface Spent {
  bytes: number;
}

const sizeOf = (value: unknown): number =>
  typeof value === "string" ? value.length : value instanceof ArrayBuffer ? value.byteLength : 8;

const run = (
  sql: QueryStorage["sql"],
  statement: SqlStatement,
  spent: Spent = { bytes: 0 },
): SqlRowResult => {
  const cursor = sql.exec(statement.sql, ...(statement.params ?? []).map(binding));
  const rows: Array<ReadonlyArray<SqlValue>> = [];
  for (const row of cursor.raw()) {
    if (rows.length >= MAX_RESULT_ROWS)
      throw new SqlResultRefused(
        `The statement returned more than ${MAX_RESULT_ROWS} rows, the most the app host returns from one statement. Read it in pages (LIMIT with a WHERE on the key).`,
      );
    for (const value of row) spent.bytes += sizeOf(value);
    if (spent.bytes > MAX_RESULT_BYTES)
      throw new SqlResultRefused(
        `The result passed ${MAX_RESULT_BYTES} bytes, the most the app host returns from one statement or batch. Read it in pages (LIMIT with a WHERE on the key).`,
      );
    rows.push(row.map(cell));
  }
  return {
    columns: [...cursor.columnNames],
    rows,
    rowsRead: cursor.rowsRead,
    rowsWritten: cursor.rowsWritten,
  };
};

const runAll = (sql: QueryStorage["sql"], statements: ReadonlyArray<SqlStatement>) => {
  if (statements.length > MAX_BATCH_STATEMENTS)
    throw new SqlResultRefused(
      `The batch has ${statements.length} statements; the app host runs at most ${MAX_BATCH_STATEMENTS} in one batch.`,
    );
  const spent: Spent = { bytes: 0 };
  return statements.map((statement) => run(sql, statement, spent));
};

const narrowed = (asked: number, ceiling: number) =>
  Number.isFinite(asked) ? Math.max(0, Math.min(asked, ceiling)) : ceiling;

const failureOf = (cause: unknown): SqlFailure =>
  cause instanceof Error
    ? { name: cause.name, message: cause.message }
    : { name: "Error", message: String(cause) };

const ROLLBACK = Symbol("apps-database/rollback");

export class AppDatabase extends DurableObject<unknown> {
  exec(statement: SqlStatement): SqlRowResult {
    return this.ctx.storage.transactionSync(() => run(this.ctx.storage.sql, statement));
  }

  batch(statements: ReadonlyArray<SqlStatement>): Array<SqlRowResult> {
    return this.ctx.storage.transactionSync(() => runAll(this.ctx.storage.sql, statements));
  }

  // external: Durable Object SQLite refuses BEGIN, SAVEPOINT, COMMIT and ROLLBACK statements, so each savepoint is a nested storage.transaction, undone with its own txn.rollback() because a rejected nested callback can abort its parent.
  async transact(feeder: SqlTxnFeeder): Promise<"committed" | "rolledBack"> {
    const storage = this.ctx.storage;
    let previous: SqlTxnOutcome | null = null;
    const attempt = (f: () => SqlRowResult | Array<SqlRowResult>): SqlTxnOutcome => {
      try {
        return { ok: true, value: f() };
      } catch (cause) {
        return { ok: false, error: failureOf(cause) };
      }
    };
    const level = async (depth: number): Promise<"release" | "rollbackTo" | "commit"> => {
      for (;;) {
        const command: SqlTxnCommand = await feeder.next(previous);
        // external: workerd keeps the calls behind a passed-on RPC result open until it is disposed.
        (command as Partial<Disposable>)[Symbol.dispose]?.();
        switch (command.op) {
          case "exec":
            previous = attempt(() => run(storage.sql, command.statement));
            break;
          case "batch": {
            let outcome: SqlTxnOutcome = { ok: true, value: null };
            await storage.transaction(async (txn) => {
              outcome = attempt(() => runAll(storage.sql, command.statements));
              if (!outcome.ok) txn.rollback();
            });
            previous = outcome;
            break;
          }
          case "savepoint": {
            if (depth + 1 > MAX_SAVEPOINT_DEPTH) {
              previous = {
                ok: false,
                error: {
                  name: "SqlTxnProtocol",
                  message: `savepoint: at most ${MAX_SAVEPOINT_DEPTH} savepoints may be open at once`,
                },
              };
              break;
            }
            previous = { ok: true, value: null };
            let ended = "release" as "release" | "rollbackTo" | "commit";
            await storage.transaction(async (txn) => {
              ended = await level(depth + 1);
              if (ended === "rollbackTo") txn.rollback();
            });
            if (ended === "commit") return "commit";
            previous = { ok: true, value: null };
            break;
          }
          case "release":
          case "rollbackTo":
            if (depth > 0) return command.op;
            previous = {
              ok: false,
              error: { name: "SqlTxnProtocol", message: `${command.op}: no savepoint is open` },
            };
            break;
          case "commit":
            return "commit";
          case "rollback":
            throw ROLLBACK;
          default:
            previous = {
              ok: false,
              error: {
                name: "SqlTxnProtocol",
                message: `Unknown transaction command ${JSON.stringify((command as { op?: unknown }).op)}`,
              },
            };
        }
      }
    };
    try {
      await storage.transaction(async () => {
        await level(0);
      });
      return "committed";
    } catch (cause) {
      if (cause === ROLLBACK) return "rolledBack";
      throw cause;
    }
  }

  readOnly(request: QueryRequest): Result<QueryResult> {
    return readOnlyQuery(this.ctx.storage, {
      ...request,
      maxRows: narrowed(request.maxRows, MAX_RESULT_ROWS),
      maxBytes: narrowed(request.maxBytes, MAX_RESULT_BYTES),
      maxCellChars: narrowed(request.maxCellChars, MAX_RESULT_BYTES),
    });
  }

  databaseSize(): number {
    return this.ctx.storage.sql.databaseSize;
  }
}

export class TransactionAborted extends Error {
  override readonly name = "TransactionAborted";
}

class HostFeeder extends RpcTarget implements SqlTxnFeeder {
  readonly #upstream: SqlTxnFeeder;
  readonly #idleMs: number;
  readonly #lifetimeMs: number;
  readonly #endsAt: number;
  readonly #pulling: (() => () => void) | undefined;
  #killed: Error | undefined;
  readonly #kill: Promise<never>;
  #rejectKill: (reason: Error) => void = () => {};

  constructor(
    upstream: SqlTxnFeeder,
    idleMs: number,
    lifetimeMs: number,
    pulling: (() => () => void) | undefined,
  ) {
    super();
    this.#upstream = upstream;
    this.#idleMs = idleMs;
    this.#lifetimeMs = lifetimeMs;
    this.#endsAt = Date.now() + lifetimeMs;
    this.#kill = new Promise<never>((_, reject) => {
      this.#rejectKill = reject;
    });
    this.#kill.catch(() => {});
    this.#pulling = pulling;
  }

  async next(previous: SqlTxnOutcome | null): Promise<SqlTxnCommand> {
    if (this.#killed !== undefined) throw this.#killed;
    const left = this.#endsAt - Date.now();
    const idle = left > this.#idleMs;
    const aborted = () =>
      new TransactionAborted(
        idle
          ? `The app sent no transaction command for ${this.#idleMs} ms; the transaction was rolled back.`
          : `The transaction stayed open past ${this.#lifetimeMs} ms, the longest the app host keeps one open; it was rolled back.`,
      );
    if (left <= 0) throw aborted();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(aborted()), idle ? this.#idleMs : left);
    });
    try {
      const pulled = this.#upstream.next(previous);
      return await Promise.race([
        this.#pulling === undefined ? pulled : pulled.finally(this.#pulling()),
        this.#kill,
        limit,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  kill(reason: Error) {
    if (this.#killed !== undefined) return;
    this.#killed = reason;
    this.#rejectKill(reason);
  }
}

export interface InvocationOptions {
  readonly idleTimeoutMs?: number | undefined;
  readonly transactionLifetimeMs?: number | undefined;
  readonly onWorkQueued?: (() => void) | undefined;
  readonly onPull?: (() => () => void) | undefined;
}

interface InvocationState {
  readonly db: AppSql;
  readonly idleMs: number;
  readonly lifetimeMs: number;
  readonly live: Set<HostFeeder>;
  ended: string | undefined;
  report: CallReport | undefined;
  resolveReport: (report: CallReport) => void;
  readonly stopped: Promise<boolean>;
  readonly onWorkQueued: (() => void) | undefined;
  readonly onPull: (() => () => void) | undefined;
}

const refuseIfEnded = (state: InvocationState, what: string) => {
  if (state.ended !== undefined)
    throw new Error(
      `${what}: this invocation has ended (${state.ended}); the app's database is no longer reachable through it.`,
    );
};

const refuseInTransaction = (state: InvocationState, what: string) => {
  refuseIfEnded(state, what);
  if (state.live.size > 0)
    throw new Error(
      `${what} was called on the app's database while this invocation has a transaction open; it would wait for that transaction forever. Run it inside the transaction, or after it ends.`,
    );
};

export class HostSqlBridge
  extends RpcTarget
  implements Omit<AppInvocation, "dup" | typeof Symbol.dispose>
{
  readonly #state: InvocationState;

  constructor(state: InvocationState) {
    super();
    this.#state = state;
  }

  async exec(statement: SqlStatement): Promise<SqlRowResult> {
    refuseInTransaction(this.#state, "exec");
    return this.#state.db.exec(statement);
  }

  async batch(statements: ReadonlyArray<SqlStatement>): Promise<ReadonlyArray<SqlRowResult>> {
    refuseInTransaction(this.#state, "batch");
    return this.#state.db.batch(statements);
  }

  async transact(feeder: SqlTxnFeeder): Promise<"committed" | "rolledBack"> {
    refuseInTransaction(this.#state, "transact");
    const host = new HostFeeder(
      feeder,
      this.#state.idleMs,
      this.#state.lifetimeMs,
      this.#state.onPull,
    );
    this.#state.live.add(host);
    try {
      return await this.#state.db.transact(host);
    } finally {
      this.#state.live.delete(host);
    }
  }

  async readOnly(request: QueryRequest): Promise<Result<QueryResult>> {
    refuseInTransaction(this.#state, "readOnly");
    return this.#state.db.readOnly(request);
  }

  async databaseSize(): Promise<number> {
    refuseInTransaction(this.#state, "databaseSize");
    return this.#state.db.databaseSize();
  }

  async report(report: CallReport): Promise<void> {
    refuseIfEnded(this.#state, "report");
    if (this.#state.report !== undefined) return;
    this.#state.report = report;
    this.#state.resolveReport(report);
  }

  async workQueued(): Promise<void> {
    refuseIfEnded(this.#state, "workQueued");
    this.#state.onWorkQueued?.();
  }

  stopped(): Promise<boolean> {
    return this.#state.stopped;
  }
}

export interface Invocation {
  readonly bridge: HostSqlBridge;
  readonly reported: Promise<CallReport>;
  readonly reportWithin: (ms: number) => Promise<CallReport | undefined>;
  readonly openTransactions: () => number;
  readonly abortTransactions: (reason?: string) => void;
  readonly stop: () => void;
  readonly end: (reason: string) => void;
}

export const openInvocation = (db: AppSql, options: InvocationOptions = {}): Invocation => {
  let resolveReport: (report: CallReport) => void = () => {};
  const reported = new Promise<CallReport>((resolve) => {
    resolveReport = resolve;
  });
  let answerStopped: (stopped: boolean) => void = () => {};
  const stopped = new Promise<boolean>((resolve) => {
    answerStopped = resolve;
  });
  const state: InvocationState = {
    db,
    idleMs: options.idleTimeoutMs ?? IDLE_TIMEOUT_MS,
    lifetimeMs: options.transactionLifetimeMs ?? TRANSACTION_LIFETIME_MS,
    live: new Set(),
    ended: undefined,
    report: undefined,
    resolveReport,
    stopped,
    onWorkQueued: options.onWorkQueued,
    onPull: options.onPull,
  };
  const abortTransactions = (reason = "The invocation ended with this transaction open") => {
    for (const feeder of state.live) feeder.kill(new TransactionAborted(reason));
  };
  return {
    bridge: new HostSqlBridge(state),
    reported,
    reportWithin: (ms) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      return Promise.race([
        reported,
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), ms);
        }),
      ]).finally(() => clearTimeout(timer));
    },
    openTransactions: () => state.live.size,
    abortTransactions,
    stop: () => answerStopped(true),
    end: (reason) => {
      if (state.ended !== undefined) return;
      state.ended = reason;
      answerStopped(false);
      abortTransactions(`The invocation ended (${reason}) with this transaction open`);
    },
  };
};
