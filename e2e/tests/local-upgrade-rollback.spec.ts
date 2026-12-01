import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Config, Effect, FileSystem, Schedule, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { request as httpRequest } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { driver } from "../support/platform.ts";
import { localNpmRegistry } from "../support/npm-registry.ts";
import { appsManifest } from "../support/apps-release.ts";
import { keyProvider } from "../support/app-links.ts";

const todaysSource = `import { defineApp, defineProvider, secrets, query, mutation, appInterval, object, string, router,
  type QueryContext, type MutationContext } from "apps";
const team = ${keyProvider("Local upgrade team service")};
const requirements = { app: { accounts: { team } } };
const add = mutation({ input: object({ text: string() }) }, async (ctx: MutationContext<typeof requirements, "app">, input) => {
  ctx.sql.exec("INSERT INTO notes (text, source) VALUES (?, ?)", input.text, "call");
  return input.text;
});
const tick = mutation({ input: object({}) }, async (ctx: MutationContext<typeof requirements, "app">) => {
  ctx.sql.exec("INSERT INTO notes (text, source) VALUES (?, ?)", "tick", "schedule");
  return ctx.app.accounts.team.id;
});
const notes = query({ input: object({}) }, async (ctx: QueryContext<typeof requirements>) =>
  ctx.sql.exec("SELECT text, source FROM notes ORDER BY seq").toArray());
const team_token = query({ input: object({}) }, async (ctx: QueryContext<typeof requirements>) =>
  ctx.app.accounts.team.fields.token);
export default defineApp(requirements, async () => ({
  tools: router({ add, tick, notes, team_token }),
  schedules: { tick: appInterval({ minutes: 1 }, tick, {}) },
}));`;

const todaysApp = [
  { path: "index.ts", content: todaysSource },
  {
    path: "migrations/0001_notes.sql",
    content:
      "CREATE TABLE notes (seq INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, source TEXT NOT NULL);\n",
  },
  { path: "data/kept.txt", content: "a file kept across the upgrade\n" },
  {
    path: "ui/index.html",
    content:
      "<!doctype html><html><head><title>Upgrade notes</title></head><body>notes page</body></html>",
  },
  appsManifest,
];

const newFormatApp = [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "local-upgrade-new",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Accounts, Provider } from "apps"
import { Effect, Layer, Redacted, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
import { SqlClient } from "effect/sql"
import { Activity, DurableClock, Workflow, WorkflowEngine } from "effect/workflow"

const Key = Provider.apiKey({ name: "Local upgrade key service", label: "API key", hosts: ["api.example.com"] })
export const accounts = Accounts.declare({ user: { key: Key } })

const table = (sql: SqlClient.SqlClient) => sql\`CREATE TABLE IF NOT EXISTS notes (text TEXT, at INTEGER)\`
const write = (text: string) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  yield* table(sql)
  yield* sql\`INSERT INTO notes VALUES (\${text}, \${Date.now()})\`
})

export const Nap = Workflow.make("Nap", {
  payload: { id: Schema.String, seconds: Schema.Number },
  success: Schema.String,
  idempotencyKey: ({ id }) => id
})
const NapLive = Nap.toLayer(({ id, seconds }) => Effect.gen(function*() {
  yield* DurableClock.sleep({ name: "nap", duration: seconds + " seconds" })
  yield* Activity.make({ name: "woke", execute: write("woke " + id).pipe(Effect.orDie) })
  return id
}))

const Add = Tool.make("add", { parameters: Schema.Struct({ text: Schema.String }), success: Schema.String })
const Notes = Tool.make("notes", { success: Schema.Array(Schema.String) }).annotate(Tool.Readonly, true)
const NapTool = Tool.make("nap", {
  parameters: Schema.Struct({ id: Schema.String, seconds: Schema.Number }),
  success: Schema.String,
  dependencies: [WorkflowEngine.WorkflowEngine]
})
const Mine = Tool.make("mine", { success: Schema.Struct({ ok: Schema.Boolean, length: Schema.Number }) }).annotate(Tool.Readonly, true)
const Tools = Toolkit.make(Add, Notes, NapTool, Mine)
const ToolsLive = Tools.toLayer({
  add: ({ text }) => write(text).pipe(Effect.as(text), Effect.orDie),
  notes: () => Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* table(sql)
    return ((yield* sql\`SELECT text FROM notes ORDER BY at\`) as ReadonlyArray<{ text: string }>).map((row) => row.text)
  }).pipe(Effect.orDie),
  nap: ({ id, seconds }) => Nap.execute({ id, seconds }, { discard: true }).pipe(Effect.as(id), Effect.orDie),
  mine: () => Effect.gen(function*() {
    const credential = yield* (yield* accounts.user.key.mine).credential
    return { ok: true, length: Redacted.value(credential.token).length }
  }).pipe(Effect.catch(() => Effect.succeed({ ok: false, length: 0 })))
})

const Mcp = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(McpServer.layerHttpRequestScoped({ name: "local-upgrade-new", version: "1.0.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28] }))
)

export const app = Layer.mergeAll(Mcp, NapLive)
`,
  },
];

const Inventory = Schema.Record(
  Schema.String,
  Schema.Struct({
    columns: Schema.Array(Schema.String),
    rows: Schema.Number,
    byApp: Schema.optionalKey(Schema.Record(Schema.String, Schema.Number)),
    byOwner: Schema.optionalKey(Schema.Record(Schema.String, Schema.Number)),
    apps: Schema.optionalKey(
      Schema.Record(
        Schema.String,
        Schema.Struct({
          owner: Schema.String,
          name: Schema.String,
          active: Schema.NullOr(Schema.String),
        }),
      ),
    ),
  }),
);

const upgradeAndRollBack = Effect.scoped(
  Effect.gen(function* () {
    const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fs = yield* FileSystem.FileSystem;
    const current = yield* Config.NonEmptyString("EXECUTOR_E2E_LOCAL_ENTRY");
    const previousVersion = yield* Config.NonEmptyString(
      "EXECUTOR_E2E_LOCAL_PREVIOUS_VERSION",
    ).pipe(Config.withDefault("2.0.0-beta.79"));
    const evidenceDirectory = yield* Config.String("EXECUTOR_E2E_UPGRADE_EVIDENCE").pipe(
      Config.withDefault(`/tmp/executor-local-upgrade-${randomBytes(4).toString("hex")}`),
    );
    yield* fs.makeDirectory(evidenceDirectory, { recursive: true });
    const record = (name: string, value: unknown) =>
      fs.writeFileString(`${evidenceDirectory}/${name}.json`, JSON.stringify(value, null, 2));
    const work = yield* fs.makeTempDirectoryScoped({ prefix: "executor-local-upgrade-" });
    const data = `${work}/data`;
    yield* processes.string(
      ChildProcess.make(
        "npm",
        [
          "install",
          "--prefix",
          `${work}/previous`,
          `executor@${previousVersion}`,
          "--no-audit",
          "--no-fund",
        ],
        { extendEnv: true },
      ),
    );
    const previous = `${work}/previous/node_modules/.bin/executor`;
    const registry = yield* localNpmRegistry.pipe(Effect.provide(FetchHttpClient.layer));
    const port = yield* driver(
      "allocate port",
      () =>
        new Promise<number>((resolve, reject) => {
          const listener = createServer();
          listener.once("error", reject);
          listener.listen(0, "127.0.0.1", () => {
            const address = listener.address();
            listener.close(() =>
              address === null || typeof address === "string"
                ? reject(new Error("No test port"))
                : resolve(address.port),
            );
          });
        }),
    );
    const address = `http://127.0.0.1:${port}`;
    const apiKey = `exp_${randomBytes(24).toString("hex")}`;
    const environment = {
      PATH: process.env.PATH ?? "",
      HOME: work,
      HOST: "127.0.0.1",
      PORT: String(port),
      EXECUTOR_PORT: String(port),
      EXECUTOR_API_KEY: apiKey,
      EXECUTOR_ENCRYPTION_KEY: randomBytes(32).toString("hex"),
      EXECUTOR_DATA_DIR: data,
      DO_NOT_TRACK: "1",
    };
    const start = (entry: string, label: string, withRegistry: boolean) =>
      processes.spawn(
        ChildProcess.make(
          "sh",
          ["-c", `exec "$0" serve >> "$1" 2>&1`, entry, `${evidenceDirectory}/${label}.log`],
          {
            extendEnv: false,
            env: {
              ...environment,
              ...(withRegistry ? { EXECUTOR_NPM_REGISTRY: registry.url } : {}),
            },
            killSignal: "SIGTERM",
            forceKillAfter: "15 seconds",
          },
        ),
      );
    let running: ChildProcessSpawner.ChildProcessHandle | undefined;
    yield* Effect.addFinalizer(() =>
      running === undefined ? Effect.void : running.kill().pipe(Effect.ignore),
    );
    const run = (entry: string, label: string, withRegistry: boolean) =>
      Effect.gen(function* () {
        running = yield* start(entry, label, withRegistry);
      });
    const stop = Effect.gen(function* () {
      if (running === undefined) return;
      yield* running.kill().pipe(Effect.ignore);
      yield* running.exitCode.pipe(Effect.timeout("30 seconds"), Effect.ignore);
      running = undefined;
    });
    const inventory = (label: string) =>
      Effect.gen(function* () {
        const output = yield* processes.string(
          ChildProcess.make(
            "bun",
            ["scripts/e2e-packaged/pglite-inventory.ts", `${data}/executor.pglite`],
            { extendEnv: true },
          ),
        );
        const tables = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Inventory))(output);
        yield* record(`${label}-inventory`, tables);
        return tables;
      });

    const parsed = (text: string): unknown =>
      Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))(text).pipe((found) =>
        found._tag === "Some" ? found.value : text,
      );
    const request = (method: string, route: string, data?: unknown) =>
      driver(`${method} ${route}`, () =>
        fetch(`${address}${route}`, {
          method,
          headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
          ...(data === undefined ? {} : { body: JSON.stringify(data) }),
        }),
      ).pipe(
        Effect.flatMap((response) =>
          driver(`read ${route}`, () => response.text()).pipe(
            Effect.map((text) => ({ status: response.status, body: parsed(text) })),
          ),
        ),
      );
    const ready = request("GET", "/v1/apps?owner=local").pipe(
      Effect.flatMap((response) =>
        response.status === 200 ? Effect.void : Effect.fail("not ready" as const),
      ),
      Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 360 }),
    );
    const until = <A>(
      read: Effect.Effect<A, unknown>,
      done: (value: A) => boolean,
      seconds: number,
    ) =>
      read.pipe(
        Effect.flatMap((value) =>
          done(value) ? Effect.succeed(value) : Effect.fail("not yet" as const),
        ),
        Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: Math.ceil(seconds / 2) }),
      );
    const mcp = <A>(step: string, use: (client: Client) => Promise<A>) =>
      Effect.scoped(
        Effect.gen(function* () {
          const client = yield* Effect.acquireRelease(
            Effect.gen(function* () {
              const created = new Client({ name: "local-upgrade-rollback", version: "1" });
              const transport: Omit<StreamableHTTPClientTransport, "sessionId"> =
                new StreamableHTTPClientTransport(new URL(`${address}/mcp`), {
                  requestInit: { headers: { authorization: `Bearer ${apiKey}` } },
                });
              yield* driver(`${step}: connect`, () => created.connect(transport));
              return created;
            }),
            (created) => driver("close MCP client", () => created.close()).pipe(Effect.ignore),
          );
          return yield* driver(step, () => use(client));
        }),
      );
    const callTool = (step: string, slug: string, tool: string, input: unknown = {}) =>
      mcp(step, (client) =>
        client
          .callTool({
            name: "call",
            arguments: { calls: { path: `tools[${JSON.stringify(slug)}].${tool}`, input } },
          })
          .then((result) => {
            const content = result.structuredContent as { status?: string; requestId?: string };
            return content?.status !== "approval-required"
              ? result.structuredContent
              : client
                  .callTool({
                    name: "resume",
                    arguments: {
                      requestId: content.requestId,
                      response: { action: "accept", content: {} },
                    },
                  })
                  .then((resumed) => resumed.structuredContent);
          }),
      );
    const appPage = (appId: string) =>
      Effect.callback<{ readonly status: number; readonly location: string }>((resume) => {
        const sent = httpRequest(
          {
            host: "127.0.0.1",
            port,
            path: "/",
            method: "GET",
            headers: {
              host: `${appId.replace(/^app_/u, "app-")}.localhost:${port}`,
              accept: "text/html",
              "sec-fetch-mode": "navigate",
            },
          },
          (response) => {
            response.resume();
            response.on("end", () =>
              resume(
                Effect.succeed({
                  status: response.statusCode ?? 0,
                  location: String(response.headers.location ?? "").replace(/[?#].*$/u, ""),
                }),
              ),
            );
          },
        );
        sent.on("error", () => resume(Effect.succeed({ status: 0, location: "" })));
        sent.end();
      });

    yield* run(previous, "1-before", true);
    yield* ready;
    const deployed = yield* request("POST", "/v1/apps/deploy", {
      owner: "local",
      name: "Local upgrade notes",
      files: todaysApp,
    });
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
    const today = (deployed.body as { app: { id: string; slug: string } }).app;
    const todayPath = `/v1/apps/${today.id}`;
    const connection = yield* request("POST", "/v1/account-connections", {
      owner: "local",
      target: { app: today.id, requirement: "team", scope: "app" },
    });
    expect(connection.status, JSON.stringify(connection.body)).toBe(200);
    const linked = yield* request("POST", "/v1/account-connections/submit", {
      connection: (connection.body as { id: string }).id,
      owner: "local",
      method: "key",
      label: "team-key",
      fields: { token: "team-token-value" },
    });
    expect(linked.status, JSON.stringify(linked.body)).toBe(200);
    yield* callTool("1: add", today.slug, "add", { text: "before the upgrade" });
    const enabled = yield* request("PATCH", `${todayPath}/schedules/tick`, {
      enabled: true,
      scope: "app",
    });
    yield* record("1-schedule-enabled", enabled);
    const notesOf = (step: string) =>
      Effect.map(
        callTool(step, today.slug, "notes"),
        (content) =>
          (
            content as {
              execution?: { value?: { value?: ReadonlyArray<{ text: string; source: string }> } };
            }
          ).execution?.value?.value ?? [],
      );
    const ticks = (rows: ReadonlyArray<{ source: string }>) =>
      rows.filter((row) => row.source === "schedule").length;
    yield* until(notesOf("1: wait for the schedule"), (rows) => ticks(rows) >= 1, 150);

    const filesOnDisk = (directory: string, test: string, pattern: string) =>
      processes
        .string(
          ChildProcess.make(
            "sh",
            [
              "-c",
              `find "$0" -type f "$1" "$2" -exec stat -c '%s %n' {} + 2>/dev/null | sort -k2`,
              directory,
              test,
              pattern,
            ],
            { extendEnv: true },
          ),
        )
        .pipe(
          Effect.map((output) =>
            output
              .split("\n")
              .filter((line) => line !== "")
              .map((line) => {
                const [size, ...path] = line.split(" ");
                return { path: path.join(" "), size: Number(size) };
              }),
          ),
        );
    const snapshot = (step: string) =>
      Effect.gen(function* () {
        const list = yield* request("GET", "/v1/apps?owner=local");
        const get = yield* request("GET", todayPath);
        const notes = yield* notesOf(`${step}: notes`);
        const token = yield* Effect.map(
          callTool(`${step}: token`, today.slug, "team_token"),
          (content) =>
            (content as { execution?: { value?: { value?: unknown } } }).execution?.value?.value,
        );
        const workspace = yield* request("GET", `${todayPath}/workspace`);
        const tools = yield* mcp(`${step}: list tools`, (client) =>
          client.listTools().then((listed) => listed.tools.map((tool) => tool.name).sort()),
        );
        const page = yield* appPage(today.id);
        const shot = {
          list: { status: list.status, body: list.body },
          get: { status: get.status, body: get.body },
          notes,
          token,
          workspace: { status: workspace.status, body: workspace.body },
          tools,
          page,
        };
        yield* record(`${step}-snapshot`, shot);
        return shot;
      });

    const before = yield* snapshot("1-before");
    yield* stop;
    const beforeTables = yield* inventory("1-before");

    yield* run(current, "2a-upgraded-idle", false);
    yield* ready;
    yield* stop;
    const idleTables = yield* inventory("2a-upgraded-idle");

    yield* run(current, "2-after-upgrade", false);
    yield* ready;
    yield* until(
      notesOf("2: wait for the schedule"),
      (rows) => ticks(rows) > ticks(before.notes),
      150,
    );
    const afterUpgrade = yield* snapshot("2-after-upgrade");
    expect(afterUpgrade.list.status).toBe(200);
    expect(afterUpgrade.get.status).toBe(200);
    expect(afterUpgrade.notes).toEqual(expect.arrayContaining([...before.notes]));
    expect(afterUpgrade.token).toEqual(before.token);
    expect(afterUpgrade.tools).toEqual(expect.arrayContaining(before.tools));

    const deployNew = (name: string) =>
      Effect.gen(function* () {
        const made = yield* request("POST", "/v1/apps/deploy", {
          owner: "local",
          name,
          files: newFormatApp,
        });
        expect(made.status, JSON.stringify(made.body)).toBe(200);
        return (made.body as { app: { id: string; slug: string } }).app;
      });
    const next = yield* deployNew("Local upgrade new format");
    const replaced = yield* deployNew("Local upgrade replaced under the old code");
    const deleted = yield* deployNew("Local upgrade deleted under the old code");
    const nextConnection = yield* request("POST", "/v1/account-connections", {
      owner: "local",
      target: { app: next.id, requirement: "key", scope: "user" },
    });
    expect(nextConnection.status, JSON.stringify(nextConnection.body)).toBe(200);
    const nextAccount = yield* request("POST", "/v1/account-connections/submit", {
      connection: (nextConnection.body as { id: string }).id,
      owner: "local",
      method: "key",
      label: "new-format-key",
      fields: { api_key: "new-format-key-value" },
    });
    expect(nextAccount.status, JSON.stringify(nextAccount.body)).toBe(200);
    yield* callTool("2: add", next.slug, "add", { text: "new format before the rollback" });
    yield* callTool("2: add replaced", replaced.slug, "add", { text: "replaced app's row" });
    yield* callTool("2: add deleted", deleted.slug, "add", { text: "deleted app's row" });
    yield* callTool("2: nap", next.slug, "nap", { id: "across-rollback", seconds: 240 });
    const newBefore = {
      notes: yield* callTool("2: notes", next.slug, "notes"),
      mine: yield* callTool("2: mine", next.slug, "mine"),
    };
    yield* record("2-new-format", newBefore);
    yield* stop;
    const upgradedTables = yield* inventory("2-after-upgrade");
    const objectsBeforeRollback = yield* filesOnDisk(`${data}/apps-host`, "-name", "*.sqlite");

    yield* run(previous, "3-after-rollback", true);
    const rolledBackReady = yield* ready.pipe(
      Effect.timeout("3 minutes"),
      Effect.as("ready"),
      Effect.catch((error: unknown) => Effect.succeed(`not ready: ${String(error)}`)),
    );
    yield* record("3-rollback-ready", { rolledBackReady });
    const afterRollback =
      rolledBackReady === "ready"
        ? yield* snapshot("3-after-rollback").pipe(
            Effect.catch((error: unknown) => Effect.succeed({ failed: String(error) })),
          )
        : { failed: rolledBackReady };
    const underOldCode =
      rolledBackReady === "ready"
        ? {
            newAppGet: yield* request("GET", `/v1/apps/${next.id}`),
            listed: yield* request("GET", "/v1/apps?owner=local"),
            search: yield* mcp("3: search", (client) =>
              client
                .callTool({ name: "search", arguments: { query: "notes" } })
                .then((result) => result.structuredContent ?? result.content),
            ).pipe(Effect.catch((error: unknown) => Effect.succeed({ failed: String(error) }))),
            callNew: yield* callTool("3: call the new-format app", next.slug, "notes").pipe(
              Effect.catch((error: unknown) => Effect.succeed({ failed: String(error) })),
            ),
            replaceByDeploy: yield* request("POST", `/v1/apps/${replaced.id}/deploy`, {
              files: todaysApp,
            }),
            replaceByApiDeploy: yield* request("POST", `/api/apps/${replaced.id}/deploy`, {
              files: todaysApp,
            }),
            deleteApp: yield* request("DELETE", `/v1/apps/${deleted.id}`),
          }
        : null;
    yield* record("3-under-old-code", underOldCode);
    yield* stop;
    const rolledBackTables = yield* inventory("3-after-rollback").pipe(
      Effect.catch((error: unknown) => Effect.succeed({ failed: String(error) })),
    );

    yield* run(current, "4-after-reupgrade", false);
    yield* ready;
    const afterReUpgrade = yield* snapshot("4-after-reupgrade");
    const newAfter = {
      notes: yield* callTool("4: notes", next.slug, "notes"),
      mine: yield* callTool("4: mine", next.slug, "mine"),
      nap: yield* until(
        Effect.map(
          request("GET", `/api/apps/${next.id}/runs?kind=workflow&name=Nap`),
          (response) => response.body as { runs?: Array<{ status: string }> },
        ),
        (body) => body.runs?.some((row) => row.status === "completed") === true,
        360,
      ).pipe(Effect.catch((error: unknown) => Effect.succeed({ failed: String(error) }))),
    };
    yield* record("4-new-format", newAfter);
    const afterOldActions = {
      replacedGet: yield* request("GET", `/v1/apps/${replaced.id}`),
      replacedNewFormatTool: yield* callTool("4: replaced", replaced.slug, "notes").pipe(
        Effect.catch((error: unknown) => Effect.succeed({ failed: String(error) })),
      ),
      replacedTodaysTool: yield* callTool("4: replaced today", replaced.slug, "team_token").pipe(
        Effect.catch((error: unknown) => Effect.succeed({ failed: String(error) })),
      ),
      deletedGet: yield* request("GET", `/v1/apps/${deleted.id}`),
      deletedPage: yield* appPage(deleted.id),
      neverExistedPage: yield* appPage("app_00000000-0000-4000-8000-000000000000"),
      deletedNewFormatTool: yield* callTool("4: deleted", deleted.slug, "notes").pipe(
        Effect.catch((error: unknown) => Effect.succeed({ failed: String(error) })),
      ),
      listed: (yield* request("GET", "/v1/apps?owner=local")).body,
    };
    yield* record("4-after-old-actions", afterOldActions);
    yield* stop;
    const finalTables = yield* inventory("4-after-reupgrade");
    const leftOnDisk = (appId: string) => filesOnDisk(data, "-path", `*${appId}*`);
    const objectsAfterReUpgrade = yield* filesOnDisk(`${data}/apps-host`, "-name", "*.sqlite");
    yield* record("4-objects", { objectsBeforeRollback, objectsAfterReUpgrade });
    const appRows = (tables: typeof Inventory.Type, appId: string) =>
      Object.fromEntries(
        Object.entries(tables)
          .filter(([, table]) => (table.byApp?.[appId] ?? 0) > 0)
          .map(([name, table]) => [name, table.byApp![appId]!]),
      );
    const leftovers = {
      deleted: { rows: appRows(finalTables, deleted.id), files: yield* leftOnDisk(deleted.id) },
      replaced: { rows: appRows(finalTables, replaced.id), files: yield* leftOnDisk(replaced.id) },
    };
    yield* record("4-leftovers", leftovers);

    const tableDiff = (from: typeof Inventory.Type, to: typeof Inventory.Type) => ({
      added: Object.keys(to)
        .filter((name) => !(name in from))
        .sort(),
      removed: Object.keys(from)
        .filter((name) => !(name in to))
        .sort(),
      columnsChanged: Object.keys(from)
        .filter(
          (name) =>
            name in to && JSON.stringify(from[name]!.columns) !== JSON.stringify(to[name]!.columns),
        )
        .map((name) => ({ name, from: from[name]!.columns, to: to[name]!.columns })),
      rowsChanged: Object.keys(from)
        .filter((name) => name in to && from[name]!.rows !== to[name]!.rows)
        .map((name) => ({ name, from: from[name]!.rows, to: to[name]!.rows })),
    });
    const diffs = {
      upgradeIdle: tableDiff(beforeTables, idleTables),
      upgrade: tableDiff(beforeTables, upgradedTables),
      rollback:
        "failed" in rolledBackTables
          ? rolledBackTables
          : tableDiff(upgradedTables, rolledBackTables as typeof Inventory.Type),
    };
    yield* record("diffs", diffs);
    yield* record("summary", {
      previousVersion,
      current,
      before,
      afterUpgrade,
      afterRollback,
      underOldCode,
      afterReUpgrade,
      newBefore,
      newAfter,
      afterOldActions,
      leftovers,
      diffs,
    });
    const appsBefore = beforeTables["public.executor_apps"]?.apps ?? {};
    const appsIdle = idleTables["public.executor_apps"]?.apps ?? {};
    const redeployedAtStart = Object.entries(appsIdle)
      .filter(([app, row]) => appsBefore[app]?.active !== row.active)
      .map(([, row]) => ({ owner: row.owner, name: row.name }));
    expect(Object.keys(appsIdle).sort()).toEqual(Object.keys(appsBefore).sort());
    expect(redeployedAtStart).toEqual([{ owner: "executor-local", name: "Executor" }]);
    expect(diffs.upgradeIdle.rowsChanged).toEqual([
      { name: "public.executor_deployments", from: 2, to: 3 },
    ]);
    expect(idleTables["public.executor_deployments"]?.byOwner).toEqual({
      ...beforeTables["public.executor_deployments"]?.byOwner,
      "executor-local":
        (beforeTables["public.executor_deployments"]?.byOwner?.["executor-local"] ?? 0) + 1,
    });
    expect(diffs.upgradeIdle.removed).toEqual([]);
    expect(diffs.upgradeIdle.columnsChanged).toEqual([]);
    expect(rolledBackReady).toBe("ready");
    expect(afterReUpgrade.notes).toEqual(expect.arrayContaining([...afterUpgrade.notes]));
    expect(afterReUpgrade.token).toEqual(before.token);
    expect(newAfter.notes).toMatchObject({
      status: "completed",
      execution: { value: { ok: true, value: ["new format before the rollback"] } },
    });
    expect(newAfter.mine).toMatchObject({
      status: "completed",
      execution: { value: { ok: true, value: { ok: true } } },
    });

    const replacedSplitUntilTodaysFormatWinsEverywhere = {
      apiVersion: (afterOldActions.replacedGet.body as { activeVersion: string | null })
        .activeVersion,
      todaysDeploy: (
        underOldCode?.replaceByApiDeploy.body as { app?: { activeVersion?: string } } | undefined
      )?.app?.activeVersion,
    };
    expect(replacedSplitUntilTodaysFormatWinsEverywhere.apiVersion).toEqual(
      replacedSplitUntilTodaysFormatWinsEverywhere.todaysDeploy,
    );
    expect(afterOldActions.replacedNewFormatTool).toMatchObject({
      status: "completed",
      execution: { value: { ok: true, value: ["replaced app's row"] } },
    });
    expect(afterOldActions.replacedTodaysTool).toMatchObject({
      execution: { value: { ok: false, error: { kind: "ToolFailure" } } },
    });

    const deletedVersions = `${data}/apps-host/versions/${deleted.id}/`;
    expect(leftovers.deleted.rows).toEqual({});
    expect(
      leftovers.deleted.files.map((file) => file.path.replace(/dpl_[\w-]+/u, "dpl_…")),
    ).toEqual([`${deletedVersions}dpl_….json`]);
    const appObjects = (objects: ReadonlyArray<{ readonly path: string }>) =>
      objects.filter((object) => /\/executor-apps-host\/[0-9a-f]{64}\.sqlite$/u.test(object.path))
        .length;
    expect(appObjects(objectsBeforeRollback)).toBe(3);
    expect(appObjects(objectsAfterReUpgrade)).toBe(3);
    expect(
      objectsBeforeRollback.filter(
        (object) => !objectsAfterReUpgrade.some((after) => after.path === object.path),
      ),
    ).toEqual([]);
    expect(
      (afterOldActions.listed as Array<{ id: string }>).some((app) => app.id === deleted.id),
    ).toBe(false);
    expect(afterOldActions.deletedGet).toMatchObject({
      status: 404,
      body: { _tag: "AppNotFound" },
    });
    expect(afterOldActions.deletedNewFormatTool).toMatchObject({
      execution: { value: { ok: false, error: { kind: "UnknownTool" } } },
    });
    expect({ ...afterOldActions.deletedPage, location: "" }).toEqual({
      ...afterOldActions.neverExistedPage,
      location: "",
    });
  }),
).pipe(Effect.provide(NodeServices.layer));

it.live(
  "a local data directory made by the last released local build is upgraded to this build, rolled back, and upgraded again, and what each step does to today's state and to new-format apps",
  () => upgradeAndRollBack,
  60 * 60_000,
);
