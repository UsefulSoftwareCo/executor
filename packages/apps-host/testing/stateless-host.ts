import { ConfigProvider, Effect, Exit, Layer, Scope } from "effect";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { withRemovals } from "../src/node/account-capabilities.ts";
import { withoutAccountsRoute } from "../src/node/capabilities.ts";
import { startAppsHost } from "../src/node/host-process.ts";
import type { StoredBuild } from "../src/contracts/host-api.ts";
import { defaultHostLimits, type HostLimits } from "../src/contracts/limits.ts";
import type { AddressAnswer } from "../src/contracts/private-address.ts";
import type { AppEgress, CapabilitiesHandler } from "../src/node/host-client.ts";
import type { Invocation } from "../src/worker/records.ts";

export type { Invocation };

const appModule = (observer: string) => `
import { RpcTarget, WorkerEntrypoint } from "cloudflare:workers";
const OBSERVER = ${JSON.stringify(observer)};
const description = {
  contractVersion: 2, appsVersion: "2.0.0", effectVersion: "4.1.6", mcp: null, accounts: [],
  settings: [], scheduledJobs: [], unknownReason: null, startFailure: null, publicPaths: [],
  http: { firstResponseMs: null },
};
const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS due (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, done_at INTEGER)",
  "CREATE TABLE IF NOT EXISTS wake_hold (ms INTEGER NOT NULL)",
];
let loaded;
const encoder = new TextEncoder();
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const json = (value, status = 200) => Response.json(value, { status });
const status = (env) => ({ failure: null, parked: [], build: env.EXECUTOR_APP_BUILD ?? null });
const first = async (db, sql, params = []) => (await db.exec({ sql, params })).rows[0]?.[0] ?? null;
const nextDue = (db) => first(db, "SELECT min(at) FROM due WHERE done_at IS NULL");
const report = async (env, db, next, pagesChanged = false) =>
  db.report({
    nextWakeAt: next === undefined ? await nextDue(db) : next,
    pagesChanged,
    status: status(env),
    batch: null,
  });
const observe = (what) =>
  fetch(OBSERVER + "/" + what).then((answer) => answer.text(), () => undefined);
class Steps extends RpcTarget {
  constructor(steps) {
    super();
    this.steps = steps;
    this.at = 0;
  }
  async next() {
    return this.steps[this.at++];
  }
}
class Abandoning extends RpcTarget {
  constructor(pulled) {
    super();
    this.pulled = pulled;
    this.calls = 0;
  }
  async next() {
    this.calls += 1;
    if (this.calls === 1)
      return { op: "exec", statement: { sql: "INSERT INTO notes (body) VALUES ('abandoned')" } };
    this.pulled();
    return new Promise(() => {});
  }
}

export default class extends WorkerEntrypoint {
  async describe() {
    return description;
  }
  async build() {
    return this.env.EXECUTOR_APP_BUILD ?? null;
  }
  async migrate(db) {
    for (const sql of SCHEMA) await db.exec({ sql });
    await report(this.env, db);
    return { applied: [], unknown: [] };
  }
  async wake(db) {
    await observe("wake-start");
    try {
      const now = Date.now();
      const hold = (await first(db, "SELECT ms FROM wake_hold")) ?? 0;
      await db.exec({ sql: "DELETE FROM wake_hold" });
      const after = await first(
        db,
        "SELECT min(at) FROM due WHERE done_at IS NULL AND at > ?",
        [now],
      );
      if (hold > 0) await pause(hold);
      await db.exec({
        sql: "UPDATE due SET done_at = ? WHERE done_at IS NULL AND at <= ?",
        params: [Date.now(), now],
      });
      await report(this.env, db, after);
    } finally {
      await observe("wake-end");
    }
  }
  async cleanup(db) {
    await report(this.env, db);
  }
  async eventsTaken(_through, db) {
    await report(this.env, db);
  }
  async accountEvent(_event, db) {
    await report(this.env, db);
    return { ok: true };
  }
  async checkAccount(account, db) {
    if (account.name === "left-waiting")
      this.ctx.waitUntil(this.env.EXECUTOR.accounts.token(account, { caller: null, invocation: null }));
    await report(this.env, db);
    return { ok: true, value: { status: "unchecked" } };
  }
  async checkCredential(_account, _credential, db) {
    await report(this.env, db);
    return { ok: true, value: { status: "unchecked" } };
  }
  async check(_input, db) {
    await report(this.env, db);
    return { ok: true, value: { status: "ok", message: null } };
  }
  async cancelRun(_run, db) {
    await report(this.env, db);
    return { ok: false, error: { reason: "RunNotFound", message: "no runs" } };
  }
  async rerunRun(_run, db) {
    await report(this.env, db);
    return { ok: false, error: { reason: "RunNotFound", message: "no runs" } };
  }
  async runJob(_job, db) {
    await report(this.env, db);
    return { ok: false, error: { reason: "JobNotFound", message: "no jobs" } };
  }
  async serve(request, db) {
    const url = new URL(request.url);
    if (url.pathname === "/stream") return this.stream(db);
    if (url.pathname === "/abandon") return this.abandon(db);
    if (url.pathname === "/forever") return this.forever(db);
    if (url.pathname === "/held") return this.held(db);
    let answer;
    try {
      answer = await this.route(url, request, db);
    } finally {
      await report(this.env, db);
    }
    return answer;
  }
  stream(db) {
    const held = db.dup();
    const { readable, writable } = new TransformStream();
    const writer = writable.getWriter();
    this.ctx.waitUntil(
      (async () => {
        try {
          await writer.write(encoder.encode("headers sent\\n"));
          await pause(200);
          const outcome = await held.transact(
            new Steps([
              { op: "exec", statement: { sql: "INSERT INTO notes (body) VALUES ('in transaction')" } },
              { op: "savepoint" },
              { op: "exec", statement: { sql: "INSERT INTO notes (body) VALUES ('rolled back')" } },
              { op: "rollbackTo" },
              { op: "commit" },
            ]),
          );
          await writer.write(encoder.encode("transaction " + outcome + "\\n"));
          await held.exec({ sql: "INSERT INTO notes (body) VALUES ('after headers')" });
          const count = await first(held, "SELECT count(*) FROM notes");
          await writer.write(encoder.encode("notes " + count + "\\n"));
          await writer.close();
          await report(this.env, held, undefined, true);
        } catch (error) {
          await writer.abort(error).catch(() => {});
        } finally {
          held[Symbol.dispose]();
        }
      })(),
    );
    return new Response(readable, { headers: { "content-type": "text/plain" } });
  }
  held(db) {
    const held = db.dup();
    const { readable, writable } = new TransformStream();
    const writer = writable.getWriter();
    this.ctx.waitUntil(
      (async () => {
        try {
          const answer = await fetch(OBSERVER + "/held");
          if (!answer.ok) throw new Error("the observer answered " + answer.status);
          await writer.write(encoder.encode("let go\\n"));
          await writer.close();
          await report(this.env, held);
        } catch (error) {
          await writer.abort(error).catch(() => {});
        } finally {
          held[Symbol.dispose]();
        }
      })(),
    );
    return new Response(readable, { headers: { "content-type": "text/plain" } });
  }
  forever(db) {
    const held = db.dup();
    const { readable, writable } = new TransformStream();
    const writer = writable.getWriter();
    void held.stopped().then(
      (stopped) => observe("stopped-" + stopped),
      () => observe("stopped-failed"),
    );
    this.ctx.waitUntil(
      (async () => {
        try {
          for (let n = 0; ; n++) {
            await writer.write(encoder.encode("tick " + n + "\\n"));
            if (n === 0) await observe("forever-started");
            await pause(100);
          }
        } catch {
          await observe("forever-cancelled");
        } finally {
          held[Symbol.dispose]();
        }
      })(),
    );
    return new Response(readable, { headers: { "content-type": "text/event-stream" } });
  }
  async abandon(db) {
    let pulled = () => {};
    const reached = new Promise((resolve) => (pulled = resolve));
    db.transact(new Abandoning(pulled)).catch(() => {});
    await reached;
    throw new Error("The handler failed with its transaction open");
  }
  async route(url, request, db) {
    switch (url.pathname) {
      case "/sql": {
        const { sql, params } = await request.json();
        try {
          const result = await db.exec({ sql, params });
          return json({ columns: result.columns, rows: result.rows });
        } catch (error) {
          return json({ error: String(error?.message ?? error) }, 400);
        }
      }
      case "/loaded":
        return json({ loaded: (loaded ??= crypto.randomUUID()) });
      case "/notes": {
        const result = await db.exec({ sql: "SELECT body FROM notes ORDER BY id" });
        return json(result.rows.map((row) => row[0]));
      }
      case "/schedule": {
        const at = Date.now() + Number(url.searchParams.get("in") ?? 0);
        await db.exec({ sql: "INSERT INTO due (at) VALUES (?)", params: [at] });
        return json({ at });
      }
      case "/queue": {
        await db.exec({ sql: "INSERT INTO due (at) VALUES (?)", params: [Date.now()] });
        await db.workQueued();
        return json({ queued: true });
      }
      case "/hold": {
        await db.exec({ sql: "DELETE FROM wake_hold" });
        await db.exec({
          sql: "INSERT INTO wake_hold (ms) VALUES (?)",
          params: [Number(url.searchParams.get("ms") ?? 0)],
        });
        return json({ held: true });
      }
      case "/claim": {
        const headers = { "x-executor-not-run": "1", "x-executor-platform-stop": "NotStarted" };
        return url.searchParams.get("body") === null
          ? new Response(null, { status: 202, headers })
          : new Response("Nothing ran.", { status: 500, headers });
      }
      case "/wait": {
        await pause(Number(url.searchParams.get("ms") ?? 0));
        return json({ waited: true });
      }
      case "/due": {
        const result = await db.exec({ sql: "SELECT id, at, done_at FROM due ORDER BY id" });
        return json(result.rows.map(([id, at, doneAt]) => ({ id, at, doneAt })));
      }
      case "/accounts": {
        const accounts = this.env.EXECUTOR.accounts;
        const owner = { kind: "app" };
        const answers = await Promise.all(
          Array.from({ length: Number(url.searchParams.get("count") ?? 1) }, (_, at) =>
            at % 2 === 0
              ? accounts.token({ name: "account" + at, owner }, { caller: null, invocation: null })
              : accounts.list("account" + at, owner),
          ),
        );
        return json({ ok: answers.filter((answer) => answer.ok).length });
      }
      case "/ask": {
        const { to } = await request.json();
        return fetch(to).then(
          async (answer) => json({ status: answer.status, text: await answer.text() }),
          (cause) => json({ refused: String(cause?.message ?? cause) }),
        );
      }
      case "/fetch": {
        const count = Number(url.searchParams.get("count") ?? 0);
        let ok = 0;
        const failures = [];
        for (let from = 0; from < count; from += 50) {
          const batch = await Promise.allSettled(
            Array.from({ length: Math.min(50, count - from) }, (_, at) =>
              fetch(OBSERVER + "/hit?n=" + (from + at)).then(async (answer) => {
                await answer.text();
                if (!answer.ok) throw new Error("the observer answered " + answer.status);
              }),
            ),
          );
          for (const settled of batch)
            if (settled.status === "fulfilled") ok += 1;
            else failures.push(String(settled.reason?.message ?? settled.reason));
        }
        return json({ ok, failed: failures.length, failures: failures.slice(0, 5) });
      }
    }
    return new Response("not found", { status: 404 });
  }
}
`;

export interface Observed {
  readonly hits: number;
  readonly seen: ReadonlyArray<string>;
  readonly wakes: ReadonlyArray<{ readonly startedAt: number; readonly endedAt: number | null }>;
  readonly mostWaking: number;
}

export interface Due {
  readonly id: number;
  readonly at: number;
  readonly doneAt: number | null;
}

export interface Answer {
  readonly status: number;
  readonly text: string;
  readonly ms: number;
}

export interface VendoredCode {
  readonly imports: string;
  readonly answers: Readonly<Record<string, string>>;
  readonly modules?: StoredBuild["modules"];
  readonly vendor: Readonly<Record<string, string>>;
}

const vendoredModules = (code: VendoredCode, observer: string): StoredBuild["modules"] => ({
  "app.js": `import App from "./stateless.js";
${code.imports}
const answers = {
${Object.entries(code.answers)
  .map(([name, body]) => `  ${JSON.stringify(name)}: async () => { ${body} },`)
  .join("\n")}
};
export default class extends App {
  async route(url) {
    try {
      return Response.json(await answers[url.pathname.slice(1)]());
    } catch (error) {
      return Response.json(String(error), { status: 500 });
    }
  }
}
`,
  "stateless.js": appModule(observer),
  ...code.modules,
});

export interface StatelessHost {
  readonly app: string;
  readonly service: string;
  readonly refusedAddresses: (addresses: ReadonlyArray<string>) => Promise<AddressAnswer>;
  readonly call: (method: string, route: string, body?: unknown) => Promise<Answer>;
  readonly json: <A>(method: string, route: string, body?: unknown) => Promise<A>;
  readonly fetch: typeof globalThis.fetch;
  readonly records: () => Promise<ReadonlyArray<Invocation>>;
  readonly note: (row: Invocation) => Promise<void>;
  readonly callsKept: () => Promise<number>;
  readonly until: <A>(
    found: (records: ReadonlyArray<Invocation>) => A | undefined,
    withinMs: number,
  ) => Promise<A | undefined>;
  readonly held: () => Promise<{
    readonly open: () => boolean;
    readonly letGo: () => Promise<Answer>;
  }>;
  readonly observed: () => Observed;
  readonly observedUntil: <A>(
    found: (observed: Observed) => A | undefined,
    withinMs: number,
  ) => Promise<A | undefined>;
  readonly wakeEnded: (index: number) => Promise<void>;
  readonly neighbour: () => Promise<{
    readonly app: string;
    readonly call: (method: string, route: string, body?: unknown) => Promise<Answer>;
  }>;
  readonly vendored: (code: VendoredCode) => Promise<{
    readonly ok: boolean;
    readonly call: (method: string, route: string, body?: unknown) => Promise<Answer>;
  }>;
  readonly profile: (name: string) => Promise<unknown>;
  readonly remove: () => Promise<boolean | undefined>;
  readonly redeploy: () => Promise<{ readonly ok: boolean; readonly at: number }>;
  readonly now: () => number;
  readonly pause: (ms: number) => Promise<void>;
  readonly within: <A>(work: Promise<A>, ms: number) => Promise<A | undefined>;
  readonly output: () => string;
}

const observing = Effect.acquireRelease(
  Effect.promise(async () => {
    const state = {
      hits: 0,
      seen: [] as Array<string>,
      wakes: [] as Array<{ startedAt: number; endedAt: number | null }>,
      waking: 0,
      mostWaking: 0,
    };
    const holding: Array<() => void> = [];
    const looks = new Set<() => void>();
    const reached = (found: () => boolean) =>
      new Promise<void>((resolve) => {
        const look = () => {
          if (!found()) return;
          looks.delete(look);
          resolve();
        };
        looks.add(look);
        look();
      });
    const server = createServer((request, response) => {
      const route = new URL(request.url ?? "/", "http://observer.invalid").pathname;
      if (route === "/hit") state.hits += 1;
      else if (route === "/wake-start") {
        state.wakes.push({ startedAt: Date.now(), endedAt: null });
        state.waking += 1;
        state.mostWaking = Math.max(state.mostWaking, state.waking);
      } else if (route === "/wake-end") {
        const open = state.wakes.find((wake) => wake.endedAt === null);
        if (open !== undefined) open.endedAt = Date.now();
        state.waking -= 1;
      } else if (route === "/held") {
        holding.push(() => response.end("ok"));
      } else state.seen.push(route.slice(1));
      if (route !== "/held") response.end("ok");
      for (const look of looks) look();
    });
    server.keepAliveTimeout = 60_000;
    await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
    const { port } = server.address() as AddressInfo;
    return { server, state, holding, reached, origin: `http://127.0.0.1:${port}` };
  }),
  ({ server }) =>
    Effect.promise(
      () =>
        new Promise<void>((closed) => {
          server.closeAllConnections();
          server.close(() => closed());
        }),
    ),
);

const waitFor = async <A>(read: () => Promise<A | undefined> | A | undefined, withinMs: number) => {
  const by = Date.now() + withinMs;
  for (;;) {
    const picked = await read();
    if (picked !== undefined || Date.now() >= by) return picked;
    await new Promise((done) => setTimeout(done, 100));
  }
};

const served = (
  capabilities: CapabilitiesHandler | undefined,
  hostLimits: Partial<HostLimits> | undefined,
  egress: ((service: string) => AppEgress) | undefined,
  settings: Readonly<Record<string, string>>,
) =>
  Effect.gen(function* () {
    const directory = yield* Effect.acquireRelease(
      Effect.sync(() => mkdtempSync(path.join(tmpdir(), "stateless-host-"))),
      (made) => Effect.sync(() => rmSync(made, { recursive: true, force: true })),
    );
    const observer = yield* observing;
    const lines: Array<string> = [];
    const host = yield* startAppsHost({
      directory,
      hostLimits: { ...defaultHostLimits, wakeSpacingMs: 0, wakesPerHour: 100_000, ...hostLimits },
      egress: egress?.(observer.origin) ?? { allowPrivateAppFetch: true },
      capabilities: withRemovals(
        {
          begin: () => Effect.succeed({ keep: false }),
          finish: () => Effect.void,
          late: () => Effect.void,
        },
        capabilities === undefined
          ? withoutAccountsRoute
          : Effect.flatMap(capabilities, (answer) =>
              answer === undefined ? withoutAccountsRoute : Effect.succeed(answer),
            ),
      ),
      onOutput: (line) => lines.push(line),
    }).pipe(
      Effect.provide(
        Layer.merge(
          NodeServices.layer,
          ConfigProvider.layer(ConfigProvider.fromUnknown({ ...process.env, ...settings })),
        ),
      ),
      Effect.orDie,
    );
    const named = () => `app_stateless_${crypto.randomUUID().slice(0, 8)}`;
    const app = named();
    const deployOf = (app: string, code?: VendoredCode) =>
      Effect.gen(function* () {
        const vendorSet = code === undefined ? undefined : JSON.stringify(code.vendor);
        const vendor =
          vendorSet === undefined ? null : createHash("sha256").update(vendorSet).digest("hex");
        if (vendorSet !== undefined)
          writeFileSync(path.join(directory, "vendor", `${vendor}.json`), vendorSet);
        const build = `bld_${crypto.randomUUID().slice(0, 8)}`;
        yield* host
          .storeBuild(build, {
            mainModule: "app.js",
            modules:
              code === undefined
                ? { "app.js": appModule(observer.origin) }
                : vendoredModules(code, observer.origin),
            url: `https://${app}.test.invalid`,
            vendor,
            contractVersion: 2,
          })
          .pipe(Effect.orDie);
        const deployed = yield* host.deploy(app, build, "organization:local").pipe(Effect.orDie);
        if (deployed.ok) yield* host.deployed(app, build).pipe(Effect.orDie);
        return deployed;
      });
    const deploy = deployOf(app);
    const first = yield* deploy;
    if (!first.ok) return yield* Effect.die(new Error(JSON.stringify(first.error)));
    const caller = { user: { id: "u1", name: "User u1" }, organization: { id: "local" } };
    const callOf =
      (app: string) =>
      async (method: string, route: string, body?: unknown): Promise<Answer> => {
        const started = Date.now();
        const response = await Effect.runPromise(
          host.call(
            app,
            new Request(`https://${app}.test.invalid${route}`, {
              method,
              ...(body === undefined
                ? {}
                : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
            }),
            caller,
            { via: "request" },
          ),
        );
        const text = await response
          .text()
          .catch((cause: unknown) => `<the body broke off: ${String(cause)}>`);
        return { status: response.status, text, ms: Date.now() - started };
      };
    const call = callOf(app);
    const records = async () => {
      const answer = await Effect.runPromise(
        host.records(app, { op: "calls", filter: { limit: 500 } }).pipe(Effect.orDie),
      );
      if (!answer.ok) throw new Error(JSON.stringify(answer.error));
      return [...(answer.value as ReadonlyArray<Invocation>)].sort(
        (a, b) => a.startedAt - b.startedAt,
      );
    };
    const note = async (row: Invocation) => {
      const answer = await Effect.runPromise(
        host.records(app, { op: "note", row }).pipe(Effect.orDie),
      );
      if (!answer.ok) throw new Error(JSON.stringify(answer.error));
    };
    const callsKept = async () => {
      const answer = await Effect.runPromise(
        host
          .records(app, {
            op: "query",
            sql: "SELECT count(*) FROM records_invocations",
            params: [],
          })
          .pipe(Effect.orDie),
      );
      if (!answer.ok) throw new Error(JSON.stringify(answer.error));
      return Number(
        (answer.value as { readonly rows: ReadonlyArray<ReadonlyArray<unknown>> }).rows[0]?.[0],
      );
    };
    const observed = (): Observed => ({
      hits: observer.state.hits,
      seen: [...observer.state.seen],
      wakes: observer.state.wakes.map((wake) => ({ ...wake })),
      mostWaking: observer.state.mostWaking,
    });
    return {
      app,
      service: observer.origin,
      refusedAddresses: (addresses) =>
        Effect.runPromise(host.refusedAddresses(addresses).pipe(Effect.orDie)),
      call,
      json: async <A>(method: string, route: string, body?: unknown) => {
        const answer = await call(method, route, body);
        if (answer.status !== 200)
          throw new Error(`${method} ${route} answered ${answer.status}: ${answer.text}`);
        return JSON.parse(answer.text) as A;
      },
      fetch: host.fetchFor(app, caller, { via: "agent" }),
      records,
      note,
      callsKept,
      until: <A>(found: (records: ReadonlyArray<Invocation>) => A | undefined, withinMs: number) =>
        waitFor(async () => found(await records()), withinMs),
      held: async () => {
        let open = true;
        const answer = call("GET", "/held").finally(() => {
          open = false;
        });
        await Promise.race([observer.reached(() => observer.holding.length > 0), answer]);
        return {
          open: () => open,
          letGo: () => {
            for (const answerIt of observer.holding.splice(0)) answerIt();
            return answer;
          },
        };
      },
      observed,
      observedUntil: <A>(found: (observed: Observed) => A | undefined, withinMs: number) =>
        waitFor(() => found(observed()), withinMs),
      wakeEnded: (index) =>
        observer.reached(() => (observer.state.wakes[index]?.endedAt ?? null) !== null),
      now: () => Date.now(),
      neighbour: async () => {
        const other = named();
        const deployed = await Effect.runPromise(deployOf(other));
        if (!deployed.ok) throw new Error(JSON.stringify(deployed.error));
        return { app: other, call: callOf(other) };
      },
      vendored: async (code: VendoredCode) => {
        const other = named();
        const deployed = await Effect.runPromise(deployOf(other, code));
        return { ok: deployed.ok, call: callOf(other) };
      },
      profile: (name: string) =>
        Effect.runPromise(host.readProfile(app, { name, owner: { kind: "app" } })),
      remove: () => Effect.runPromise(host.remove(app)),
      redeploy: async () => {
        const deployed = await Effect.runPromise(deploy);
        return { ok: deployed.ok, at: Date.now() };
      },
      pause: (ms: number) => new Promise<void>((done) => setTimeout(done, ms)),
      within: <A>(work: Promise<A>, ms: number) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        return Promise.race([
          work,
          new Promise<undefined>((done) => {
            timer = setTimeout(() => done(undefined), ms);
          }),
        ]).finally(() => clearTimeout(timer));
      },
      output: () => lines.join("\n"),
    } satisfies StatelessHost;
  });

export const statelessHostWith = (
  capabilities?: CapabilitiesHandler,
  hostLimits?: Partial<HostLimits>,
  egress?: (service: string) => AppEgress,
  settings: Readonly<Record<string, string>> = {},
): Effect.Effect<StatelessHost, never, Scope.Scope> =>
  Effect.map(
    Effect.acquireRelease(
      Effect.promise(async () => {
        const scope = await Effect.runPromise(Scope.make());
        const host = await Effect.runPromise(
          served(capabilities, hostLimits, egress, settings).pipe(
            Effect.provideService(Scope.Scope, scope),
          ),
        ).catch(async (cause: unknown) => {
          await Effect.runPromise(Scope.close(scope, Exit.void));
          throw cause;
        });
        return { host, scope };
      }),
      ({ scope }) => Effect.promise(() => Effect.runPromise(Scope.close(scope, Exit.void))),
    ),
    ({ host }) => host,
  );

export const statelessHost = statelessHostWith();

export const named = (records: ReadonlyArray<Invocation>, name: string) =>
  records.filter((row) => row.name === name);
