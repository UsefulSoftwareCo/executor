import { DurableObject, RpcTarget } from "cloudflare:workers";
import type {
  DurableObjectClass,
  DurableObjectNamespace,
  WorkerLoader,
} from "@cloudflare/workers-types";
import { Records } from "../src/worker/records.ts";
import { APP_DATABASE_FACET, AppDatabase, openInvocation } from "../src/worker/app-database.ts";
import { readOnlyQuery } from "../../apps-next/src/internal/query.ts";
import type {
  AppSql,
  QueryRequest,
  SqlTxnCommand,
  SqlTxnFeeder,
  SqlTxnOutcome,
} from "../../apps-next/src/contract.ts";
import { sqliteCache } from "../../app-cache/src/sqlite.ts";
import { Effect } from "effect";

export { AppDatabase };

const LEGACY_FACET = "app";

const failureText = (cause: unknown) =>
  cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause);

class Scripted extends RpcTarget implements SqlTxnFeeder {
  readonly outcomes: Array<SqlTxnOutcome | null> = [];
  released = 0;
  #at = 0;
  constructor(readonly steps: ReadonlyArray<SqlTxnCommand & { readonly pauseMs?: number }>) {
    super();
  }
  async next(previous: SqlTxnOutcome | null): Promise<SqlTxnCommand> {
    this.outcomes.push(previous);
    const step = this.steps[this.#at++];
    if (step === undefined) return new Promise<SqlTxnCommand>(() => {});
    if (step.pauseMs !== undefined)
      await new Promise((resolve) => setTimeout(resolve, step.pauseMs));
    // external: workerd gives every object an RPC call returns a disposer, so a command the app host passes on has one.
    return Object.assign({ ...step }, { [Symbol.dispose]: () => void (this.released += 1) });
  }
  async releasedWithin(ms: number) {
    for (const until = Date.now() + ms; this.released < this.#at && Date.now() < until;)
      await new Promise((resolve) => setTimeout(resolve, 10));
    return this.released;
  }
}

const settled = <A>(promise: Promise<A>) =>
  promise.then(
    (value) => ({ ok: true as const, value }),
    (cause: unknown) => ({ ok: false as const, error: failureText(cause) }),
  );

interface Env {
  readonly HARNESS: DurableObjectNamespace;
  readonly LOADER: WorkerLoader;
  readonly LEGACY_CODE: string;
}

export class Harness extends DurableObject<Env> {
  #maxBytes: number | undefined;

  #database(): AppSql {
    return this.ctx.facets.get(APP_DATABASE_FACET, () => ({
      class: (this.ctx as unknown as { exports: { AppDatabase: DurableObjectClass } }).exports
        .AppDatabase,
    })) as unknown as AppSql;
  }
  #measuresUsage = false;
  #now: number | undefined;
  #store: Records | undefined;
  #cursors: Array<{ readonly rowsRead: number; readonly rowsWritten: number }> = [];

  #records(): Records {
    const { storage } = this.ctx;
    this.#store ??= new Records(
      {
        sql: {
          exec: (query, ...bindings) => {
            const cursor = storage.sql.exec(query, ...bindings);
            this.#cursors.push(cursor);
            return cursor;
          },
          get databaseSize() {
            return storage.sql.databaseSize;
          },
        },
        transactionSync: (closure) => storage.transactionSync(closure),
      },
      {
        now: () => this.#now ?? Date.now(),
        ...(this.#maxBytes === undefined ? {} : { maxBytes: this.#maxBytes }),
        measuresUsage: this.#measuresUsage,
      },
    );
    return this.#store;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/size")
        return Response.json({ bytes: this.ctx.storage.sql.databaseSize });
      const body = (await request.json()) as {
        readonly method?: string;
        readonly args?: ReadonlyArray<unknown>;
        readonly now?: number;
        readonly maxBytes?: number;
        readonly measuresUsage?: boolean;
        readonly setup?: ReadonlyArray<string>;
        readonly query?: QueryRequest;
      };
      if (body.maxBytes !== undefined || body.measuresUsage !== undefined) this.#store = undefined;
      if (body.maxBytes !== undefined) this.#maxBytes = body.maxBytes;
      if (body.measuresUsage !== undefined) this.#measuresUsage = body.measuresUsage;
      if (url.pathname === "/records") {
        this.#now = body.now;
        const records = this.#records() as unknown as Record<
          string,
          (...args: Array<unknown>) => unknown
        >;
        const method = body.method === undefined ? undefined : records[body.method];
        if (typeof method !== "function")
          return new Response(`no method ${body.method}`, { status: 400 });
        this.#cursors = [];
        const value = method.apply(records, [...(body.args ?? [])]);
        const rowsRead = this.#cursors.reduce((total, cursor) => total + cursor.rowsRead, 0);
        const rowsWritten = this.#cursors.reduce((total, cursor) => total + cursor.rowsWritten, 0);
        return Response.json({ value: value ?? null, rowsRead, rowsWritten });
      }
      if (url.pathname === "/host-sql") {
        for (const statement of body.setup ?? []) this.ctx.storage.sql.exec(statement);
        return Response.json({
          value: readOnlyQuery(this.ctx.storage, body.query as QueryRequest),
        });
      }
      if (url.pathname === "/cache") {
        const { commands } = body as unknown as { readonly commands: ReadonlyArray<unknown> };
        let rowsWritten = 0;
        const cached = sqliteCache({
          sql: {
            exec: (query, ...bindings) => {
              const cursor = this.ctx.storage.sql.exec(query, ...bindings);
              const rows = cursor.toArray();
              rowsWritten += cursor.rowsWritten;
              return { toArray: () => rows, one: () => rows[0] };
            },
          },
          transactionSync: (work) => this.ctx.storage.transactionSync(work),
        });
        const value: Array<number> = [];
        for (const command of commands) {
          rowsWritten = 0;
          await Effect.runPromise(cached("test", command));
          value.push(rowsWritten);
        }
        return Response.json({ value });
      }
      if (url.pathname === "/legacy") {
        const worker = this.env.LOADER.get("records-legacy-facet", async () => ({
          compatibilityDate: "2026-07-30",
          mainModule: "facet.js",
          modules: { "facet.js": this.env.LEGACY_CODE },
        }));
        const facet = this.ctx.facets.get(LEGACY_FACET, () => ({
          class: worker.getDurableObjectClass("Facet"),
        })) as unknown as {
          run(setup: ReadonlyArray<string>, query: QueryRequest): Promise<unknown>;
        };
        const value = await facet.run(body.setup ?? [], body.query as QueryRequest);
        this.ctx.facets.abort(LEGACY_FACET, new Error("The legacy facet is replaced"));
        return Response.json({ value });
      }
      if (url.pathname === "/results") {
        const database = this.#database();
        const statements = (body as { readonly statements?: ReadonlyArray<string> }).statements;
        const batch = (body as { readonly batch?: ReadonlyArray<string> }).batch ?? [];
        const run = async (sql: string) => {
          const result = await settled(database.exec({ sql }));
          return result.ok
            ? { ok: true, rows: result.value.rows.length }
            : { ok: false, error: result.error };
        };
        const execs = [];
        for (const sql of statements ?? []) execs.push(await run(sql));
        const batched = await settled(database.batch(batch.map((sql) => ({ sql }))));
        const read = await database.readOnly(body.query as QueryRequest);
        return Response.json({
          value: {
            execs,
            batch: batched.ok ? { ok: true, results: batched.value.length } : batched,
            read: read.ok
              ? { ok: true, rows: read.value.rows.length, truncated: read.value.truncated }
              : read,
            after: await run("SELECT 1"),
          },
        });
      }
      if (url.pathname === "/transaction") {
        const asked = body as unknown as {
          readonly steps: ReadonlyArray<SqlTxnCommand & { readonly pauseMs?: number }>;
          readonly idleTimeoutMs?: number;
          readonly transactionLifetimeMs?: number;
          readonly setup?: ReadonlyArray<string>;
          readonly read: string;
        };
        const database = this.#database();
        for (const statement of asked.setup ?? []) await database.exec({ sql: statement });
        const invocation = openInvocation(database, {
          idleTimeoutMs: asked.idleTimeoutMs,
          transactionLifetimeMs: asked.transactionLifetimeMs,
        });
        const feeder = new Scripted(asked.steps);
        const started = Date.now();
        const ended = await settled(invocation.bridge.transact(feeder));
        const ms = Date.now() - started;
        invocation.end("done");
        return Response.json({
          value: {
            ended,
            ms,
            outcomes: feeder.outcomes,
            released: await feeder.releasedWithin(2_000),
            rows: (await database.exec({ sql: asked.read })).rows,
          },
        });
      }
      if (url.pathname === "/database") {
        const database = this.#database();
        const failed: Array<string> = [];
        for (const statement of body.setup ?? [])
          await database.exec({ sql: statement }).catch((cause: unknown) => {
            failed.push(cause instanceof Error ? cause.message : String(cause));
          });
        return Response.json({
          value: {
            failed,
            read: await database.readOnly(body.query as QueryRequest),
            bytes: await database.databaseSize(),
          },
        });
      }
      return new Response("not found", { status: 404 });
    } catch (cause) {
      return Response.json(
        { thrown: cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause) },
        { status: 500 },
      );
    }
  }
}

export default {
  fetch(request: Request, env: Env) {
    const name = new URL(request.url).searchParams.get("object") ?? "records";
    return env.HARNESS.get(env.HARNESS.idFromName(name)).fetch(
      request as never,
    ) as unknown as Promise<Response>;
  },
};
