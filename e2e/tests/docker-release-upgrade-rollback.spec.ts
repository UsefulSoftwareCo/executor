import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Config, Console, Effect, Exit, FileSystem, Schedule, Schema } from "effect";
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
const team = ${keyProvider("Upgrade team service")};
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
      name: "upgrade-new",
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

const Key = Provider.apiKey({ name: "Upgrade key service", label: "API key", hosts: ["api.example.com"] })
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
  Layer.provide(McpServer.layerHttpRequestScoped({ name: "upgrade-new", version: "1.0.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28] }))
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
    const image = yield* Config.String("EXECUTOR_E2E_DOCKER_IMAGE");
    const previous = yield* Config.NonEmptyString("EXECUTOR_E2E_DOCKER_PREVIOUS_IMAGE").pipe(
      Config.withDefault("ghcr.io/usefulsoftwareco/executor-selfhost:beta"),
    );
    const evidenceDirectory = yield* Config.String("EXECUTOR_E2E_UPGRADE_EVIDENCE").pipe(
      Config.withDefault(`/tmp/executor-upgrade-rollback-${randomBytes(4).toString("hex")}`),
    );
    yield* fs.makeDirectory(evidenceDirectory, { recursive: true });
    const record = (name: string, value: unknown) =>
      fs.writeFileString(`${evidenceDirectory}/${name}.json`, JSON.stringify(value, null, 2));
    const registry = yield* localNpmRegistry.pipe(Effect.provide(FetchHttpClient.layer));
    const id = `executor-upgrade-${randomBytes(6).toString("hex")}`;
    const run = (args: readonly string[]) =>
      processes.string(ChildProcess.make("docker", args, { extendEnv: true }));
    const runQuietly = (args: readonly string[]) =>
      processes.string(ChildProcess.make("docker", args, { extendEnv: true, stderr: "pipe" }), {
        includeStderr: true,
      });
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
    const origin = `http://localhost:${port}`;
    const environment = {
      DO_NOT_TRACK: "1",
      EXECUTOR_APPS_PLATFORM: "true",
      PORT: String(port),
      BETTER_AUTH_URL: origin,
      BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
      EXECUTOR_ENCRYPTION_KEY: randomBytes(32).toString("hex"),
    };
    const environmentFlags = Object.entries(environment).flatMap(([name, value]) => [
      "--env",
      `${name}=${value}`,
    ]);
    yield* Effect.acquireRelease(run(["volume", "create", id]), () =>
      run(["volume", "rm", id]).pipe(Effect.orDie),
    );
    const start = (tag: string) =>
      run([
        "run",
        "--detach",
        "--name",
        id,
        "--init",
        "--network",
        "host",
        "--volume",
        `${id}:/app/data`,
        ...environmentFlags,
        ...(tag === previous ? ["--env", `EXECUTOR_NPM_REGISTRY=${registry.url}`] : []),
        tag,
      ]);
    const logs = runQuietly(["logs", id]).pipe(Effect.orElseSucceed(() => ""));
    const filesOnDisk = (directory: string, filter = "") =>
      run([
        "run",
        "--rm",
        "--volume",
        `${id}:/app/data`,
        "busybox:latest",
        "sh",
        "-c",
        `find ${directory} -type f ${filter} -exec stat -c '%s %n' {} + 2>/dev/null | sort -k2`,
      ]).pipe(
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
    const stop = (label: string) =>
      Effect.gen(function* () {
        yield* fs.writeFileString(`${evidenceDirectory}/${label}-container.log`, yield* logs);
        yield* run(["rm", "--force", id]);
      });
    yield* Effect.addFinalizer((exit) =>
      (Exit.isFailure(exit)
        ? logs.pipe(
            Effect.flatMap((text) => Console.error(text.slice(-6000))),
            Effect.ignore,
          )
        : Effect.void
      ).pipe(Effect.andThen(run(["rm", "--force", id]).pipe(Effect.ignore))),
    );
    const inventory = (tag: string, label: string) =>
      Effect.gen(function* () {
        const exporter = `${id}-export`;
        yield* run([
          "run",
          "--name",
          exporter,
          "--volume",
          `${id}:/app/data`,
          ...environmentFlags,
          tag,
          "executor-host",
          "export",
          "/tmp/export.tar",
        ]);
        const archive = `${evidenceDirectory}/${label}.tar`;
        yield* run(["cp", `${exporter}:/tmp/export.tar`, archive]);
        yield* run(["rm", "--force", exporter]);
        const output = yield* processes.string(
          ChildProcess.make("bun", ["scripts/e2e-packaged/pglite-inventory.ts", archive], {
            extendEnv: true,
          }),
        );
        yield* fs.remove(archive);
        const tables = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Inventory))(output);
        yield* record(`${label}-inventory`, tables);
        return tables;
      });

    let cookie = "";
    const parsed = (text: string): unknown =>
      Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))(text).pipe((found) =>
        found._tag === "Some" ? found.value : text,
      );
    const request = (method: string, route: string, data?: unknown, session = cookie) =>
      driver(`${method} ${route}`, () =>
        fetch(`${address}${route}`, {
          method,
          headers: {
            origin,
            "content-type": "application/json",
            ...(session === "" ? {} : { cookie: session }),
          },
          ...(data === undefined ? {} : { body: JSON.stringify(data) }),
        }),
      ).pipe(
        Effect.flatMap((response) =>
          driver(`read ${route}`, () => response.text()).pipe(
            Effect.map((text) => ({
              status: response.status,
              body: parsed(text),
              setCookie: response.headers.getSetCookie(),
            })),
          ),
        ),
      );
    const ready = request("GET", "/health").pipe(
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
    const cookieOf = (setCookie: ReadonlyArray<string>) =>
      setCookie.map((part) => part.split(";")[0]).join("; ");
    const connectMcp = (key: string, organization: string) =>
      Effect.acquireRelease(
        Effect.gen(function* () {
          const client = new Client({ name: "upgrade-rollback", version: "1" });
          const transport: Omit<StreamableHTTPClientTransport, "sessionId"> =
            new StreamableHTTPClientTransport(new URL(`${address}/mcp`), {
              requestInit: {
                headers: {
                  authorization: `Bearer ${key}`,
                  "x-executor-organization": organization,
                },
              },
            });
          yield* driver("connect over MCP", () => client.connect(transport));
          return client;
        }),
        (client) => driver("close MCP client", () => client.close()).pipe(Effect.ignore),
      );

    yield* start(previous);
    yield* ready;
    const setup = yield* request("POST", "/api/auth/self-host/setup", {
      name: "Upgrade Owner",
      email: "upgrade-owner@example.test",
      password: "Synthetic-release-password-123!",
      organizationName: "Upgrade lab",
    });
    expect(setup.status, JSON.stringify(setup.body)).toBe(200);
    cookie = cookieOf(setup.setCookie);
    const organizations = (yield* request("GET", "/api/auth/organization/list")).body as Array<{
      id: string;
      slug: string;
    }>;
    const organization = organizations[0]!;
    const prefix = `/api/organizations/${organization.id}`;
    const invited = yield* request("POST", "/api/auth/organization/invite-member", {
      email: "upgrade-member@example.test",
      role: "member",
      organizationId: organization.id,
    });
    expect(invited.status, JSON.stringify(invited.body)).toBe(200);
    const joined = yield* request(
      "POST",
      "/api/auth/self-host/register",
      {
        invitation: (invited.body as { id: string }).id,
        email: "upgrade-member@example.test",
        name: "Upgrade Member",
        password: "Synthetic-release-password-123!",
      },
      "",
    );
    expect(joined.status, JSON.stringify(joined.body)).toBe(200);
    const memberCookie = cookieOf(joined.setCookie);

    const deployed = yield* request("POST", `${prefix}/apps/deploy`, {
      name: "Upgrade notes",
      files: todaysApp,
    });
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
    const today = deployed.body as { id: string; slug: string };
    const todayPath = `${prefix}/apps/${today.id}`;
    const access = (yield* request("GET", `${todayPath}/access`)).body as { revision: string };
    expect(
      (yield* request("PATCH", `${todayPath}/access`, {
        revision: access.revision,
        audience: { kind: "everyone" },
      })).status,
    ).toBe(200);
    const started = yield* request("POST", `${todayPath}/accounts/app/team/connections`, {});
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    const submitted = yield* request(
      "POST",
      `${prefix}/connections/${(started.body as { id: string }).id}/submit`,
      { method: "key", label: "team-key", fields: { token: "team-token-value" } },
    );
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
    const call = (
      tool: string,
      kind: "query" | "mutation",
      input: unknown = {},
      session = cookie,
    ) => request("POST", `${todayPath}/tools/call`, { tool, kind, input }, session);
    expect((yield* call("add", "mutation", { text: "before the upgrade" })).status).toBe(200);
    const enabled = yield* request("PATCH", `${todayPath}/schedules/tick`, {
      enabled: true,
      scope: "app",
    });
    expect(enabled.status, JSON.stringify(enabled.body)).toBe(200);
    const runsOf = (appId: string) =>
      Effect.map(
        request("GET", `${prefix}/scheduled-runs?app=${appId}`),
        (response) => response.body as ReadonlyArray<unknown>,
      );
    yield* until(runsOf(today.id), (runs) => Array.isArray(runs) && runs.length >= 1, 150);

    const issued = yield* request("POST", "/api/auth/api-key/create", { name: "Upgrade agent" });
    expect(issued.status, JSON.stringify(issued.body)).toBe(200);
    const key = (issued.body as { key: string }).key;
    const mcpTools = (step: string) =>
      Effect.scoped(
        Effect.gen(function* () {
          const client = yield* connectMcp(key, organization.id);
          const listed = yield* driver(`${step}: list tools`, () => client.listTools());
          return listed.tools.map((tool) => tool.name).sort();
        }),
      );

    const appPage = (slug: string) =>
      Effect.callback<{
        readonly status: number;
        readonly location: string;
        readonly body: string;
      }>((resume) => {
        const sent = httpRequest(
          {
            host: "127.0.0.1",
            port,
            path: "/",
            method: "GET",
            headers: {
              host: `${slug}.${organization.slug}.localhost:${port}`,
              accept: "text/html",
              "sec-fetch-mode": "navigate",
            },
          },
          (response) => {
            const chunks: Array<Buffer> = [];
            response.on("data", (chunk: Buffer) => chunks.push(chunk));
            response.on("end", () =>
              resume(
                Effect.succeed({
                  status: response.statusCode ?? 0,
                  location: String(response.headers.location ?? ""),
                  body: Buffer.concat(chunks).toString("utf8").slice(0, 300),
                }),
              ),
            );
          },
        );
        sent.on("error", (error) =>
          resume(Effect.succeed({ status: 0, location: "", body: String(error) })),
        );
        sent.end();
      });
    const snapshot = (step: string) =>
      Effect.gen(function* () {
        const list = yield* request("GET", `${prefix}/apps`);
        const get = yield* request("GET", todayPath);
        const notes = yield* call("notes", "query");
        const memberNotes = yield* call("notes", "query", {}, memberCookie);
        const token = yield* call("team_token", "query");
        const links = yield* request("GET", `${todayPath}/accounts/app`);
        const runs = yield* runsOf(today.id);
        const workspace = yield* request("GET", `${todayPath}/workspace`);
        const dashboard = yield* request("GET", "/");
        const page = yield* appPage(today.slug);
        const tools = yield* mcpTools(step).pipe(
          Effect.catch((error) => Effect.succeed([`failed: ${String(error)}`])),
        );
        const shot = {
          list: { status: list.status, body: list.body },
          get: { status: get.status, body: get.body },
          notes: { status: notes.status, body: notes.body },
          memberNotes: { status: memberNotes.status, body: memberNotes.body },
          token: { status: token.status, body: token.body },
          links: { status: links.status, body: links.body },
          runs: Array.isArray(runs) ? runs.length : runs,
          workspaceFiles: Array.isArray((workspace.body as { files?: unknown })?.files)
            ? (workspace.body as { files: Array<{ path: string }> }).files
                .map((file) => file.path)
                .sort()
            : workspace.status,
          dashboard: dashboard.status,
          page: {
            status: page.status,
            location: page.location.replace(/request=[^&]*/u, "request=…"),
          },
          tools,
        };
        yield* record(`${step}-snapshot`, shot);
        return shot;
      });

    const before = yield* snapshot("1-before");
    yield* stop("1-before");
    const beforeTables = yield* inventory(previous, "1-before");

    yield* start(image);
    yield* ready;
    yield* stop("2a-upgraded-idle");
    const idleTables = yield* inventory(image, "2a-upgraded-idle");
    yield* start(image);
    yield* ready;
    yield* until(runsOf(today.id), (runs) => runs.length > (before.runs as number), 150);
    const afterUpgrade = yield* snapshot("2-after-upgrade");
    expect(afterUpgrade.list.status).toBe(200);
    expect(afterUpgrade.get.status).toBe(200);
    expect(afterUpgrade.notes.body).toEqual(
      expect.arrayContaining((before.notes.body as Array<unknown>) ?? []),
    );
    expect(afterUpgrade.token.body).toEqual(before.token.body);
    expect(afterUpgrade.links.body).toEqual(before.links.body);
    expect(afterUpgrade.workspaceFiles).toEqual(before.workspaceFiles);
    expect(afterUpgrade.tools).toEqual(expect.arrayContaining(before.tools));

    const fresh = yield* request("POST", `${prefix}/apps/deploy`, {
      name: "Upgrade new format",
      files: newFormatApp,
    });
    expect(fresh.status, JSON.stringify(fresh.body)).toBe(200);
    const next = fresh.body as { id: string; slug: string };
    const nextAccess = (yield* request("GET", `${prefix}/apps/${next.id}/access`)).body as {
      revision: string;
    };
    yield* request("PATCH", `${prefix}/apps/${next.id}/access`, {
      revision: nextAccess.revision,
      audience: { kind: "everyone" },
    });
    const nextConnection = yield* request(
      "POST",
      `/dashboard/api/apps-host/apps/${next.id}/accounts/key/connections`,
    );
    expect(nextConnection.status, JSON.stringify(nextConnection.body)).toBe(200);
    const nextAccount = yield* request(
      "POST",
      `${prefix}/connections/${(nextConnection.body as { connection: string }).connection}/submit`,
      { method: "key", label: "new-format-key", fields: { api_key: "new-format-key-value" } },
    );
    expect(nextAccount.status, JSON.stringify(nextAccount.body)).toBe(200);
    const newTool = (step: string, tool: string, input: unknown = {}, slug = next.slug) =>
      Effect.scoped(
        Effect.gen(function* () {
          const client = yield* connectMcp(key, organization.id);
          const result = yield* driver(`${step}: ${tool}`, () =>
            client.callTool({
              name: "call",
              arguments: { calls: { path: `tools[${JSON.stringify(slug)}].${tool}`, input } },
            }),
          );
          const content = result.structuredContent as {
            status?: string;
            requestId?: string;
          };
          if (content?.status !== "approval-required") return result.structuredContent;
          const resumed = yield* driver(`${step}: approve ${tool}`, () =>
            client.callTool({
              name: "resume",
              arguments: {
                requestId: content.requestId,
                response: { action: "accept", content: {} },
              },
            }),
          );
          return resumed.structuredContent;
        }),
      );
    const extra = (name: string) =>
      Effect.gen(function* () {
        const made = yield* request("POST", `${prefix}/apps/deploy`, { name, files: newFormatApp });
        expect(made.status, JSON.stringify(made.body)).toBe(200);
        const app = made.body as { id: string; slug: string };
        const revision = (yield* request("GET", `${prefix}/apps/${app.id}/access`)).body as {
          revision: string;
        };
        yield* request("PATCH", `${prefix}/apps/${app.id}/access`, {
          revision: revision.revision,
          audience: { kind: "everyone" },
        });
        return app;
      });
    const replaced = yield* extra("Upgrade replaced under the old code");
    const deleted = yield* extra("Upgrade deleted under the old code");
    yield* newTool("2-new", "add", { text: "replaced app's new-format row" }, replaced.slug);
    yield* newTool("2-new", "add", { text: "deleted app's new-format row" }, deleted.slug);
    yield* newTool("2-new", "add", { text: "new format before the rollback" });
    yield* newTool("2-new", "nap", { id: "across-rollback", seconds: 240 });
    const newBefore = {
      notes: yield* newTool("2-new", "notes"),
      mine: yield* newTool("2-new", "mine"),
      runs: (yield* request("GET", `${prefix}/apps/${next.id}/runs?kind=workflow&name=Nap`)).body,
    };
    yield* record("2-new-format", newBefore);
    yield* stop("2-after-upgrade");
    const upgradedTables = yield* inventory(image, "2-after-upgrade");
    const objectsBeforeRollback = yield* filesOnDisk(
      "/app/data/apps-host/objects",
      "-name '*.sqlite'",
    );

    yield* start(previous);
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
    const rollbackNewApp =
      rolledBackReady === "ready"
        ? {
            get: yield* request("GET", `${prefix}/apps/${next.id}`),
            listed: yield* request("GET", `${prefix}/apps`),
            dashboardApp: yield* request("GET", `/org/${organization.slug}/apps/${next.id}`),
          }
        : null;
    yield* record("3-rollback-new-app", rollbackNewApp);
    const oldMcp =
      rolledBackReady === "ready"
        ? yield* Effect.scoped(
            Effect.gen(function* () {
              const client = yield* connectMcp(key, organization.id);
              const search = yield* driver("3: search", () =>
                client.callTool({ name: "search", arguments: { query: "notes" } }),
              );
              const called = yield* driver("3: call the new-format app", () =>
                client.callTool({
                  name: "call",
                  arguments: {
                    calls: { path: `tools[${JSON.stringify(next.slug)}].notes`, input: {} },
                  },
                }),
              );
              return {
                search: search.structuredContent ?? search.content,
                call: called.structuredContent ?? called.content,
              };
            }),
          ).pipe(Effect.catch((error: unknown) => Effect.succeed({ failed: String(error) })))
        : null;
    yield* record("3-rollback-mcp", oldMcp);
    const underOldCode =
      rolledBackReady === "ready"
        ? {
            replaceByDeploy: yield* request("POST", `${prefix}/apps/${replaced.id}/deploy`, {
              files: todaysApp,
            }),
            deleteApp: yield* request("DELETE", `${prefix}/apps/${deleted.id}`),
            todaysNotesAfter: yield* call("notes", "query"),
            replacedGet: yield* request("GET", `${prefix}/apps/${replaced.id}`),
            deletedGet: yield* request("GET", `${prefix}/apps/${deleted.id}`),
          }
        : null;
    yield* record("3-under-old-code", underOldCode);
    yield* stop("3-after-rollback");
    const rolledBackTables = yield* inventory(previous, "3-after-rollback").pipe(
      Effect.catch((error: unknown) => Effect.succeed({ failed: String(error) })),
    );

    yield* start(image);
    yield* ready;
    const afterReUpgrade = yield* snapshot("4-after-reupgrade");
    const newAfter = {
      notes: yield* newTool("4-new", "notes"),
      mine: yield* newTool("4-new", "mine"),
      nap: yield* until(
        Effect.map(
          request("GET", `${prefix}/apps/${next.id}/runs?kind=workflow&name=Nap`),
          (response) => response.body as { runs?: Array<{ status: string }> },
        ),
        (body) => body.runs?.some((row) => row.status === "completed") === true,
        360,
      ).pipe(Effect.catch((error: unknown) => Effect.succeed({ failed: String(error) }))),
      notesAfterNap: yield* newTool("4-new", "notes"),
    };
    yield* record("4-new-format", newAfter);
    const callOn = (appId: string, tool: string) =>
      request("POST", `${prefix}/apps/${appId}/tools/call`, { tool, kind: "query", input: {} });
    const afterOldActions = {
      replacedGet: yield* request("GET", `${prefix}/apps/${replaced.id}`),
      replacedTodaysTool: yield* callOn(replaced.id, "notes"),
      replacedNewFormatTool: yield* newTool("4-replaced", "notes", {}, replaced.slug).pipe(
        Effect.catch((error: unknown) => Effect.succeed({ failed: String(error) })),
      ),
      deletedGet: yield* request("GET", `${prefix}/apps/${deleted.id}`),
      deletedPage: yield* appPage(deleted.slug),
      neverExistedPage: yield* appPage("upgrade-never-existed"),
      deletedListed: ((yield* request("GET", `${prefix}/apps`)).body as Array<{ id: string }>).some(
        (app) => app.id === deleted.id,
      ),
      deletedNewFormatTool: yield* newTool("4-deleted", "notes", {}, deleted.slug).pipe(
        Effect.catch((error: unknown) => Effect.succeed({ failed: String(error) })),
      ),
      listed: (yield* request("GET", `${prefix}/apps`)).body,
    };
    yield* record("4-after-old-actions", afterOldActions);
    yield* stop("4-after-reupgrade");
    const finalTables = yield* inventory(image, "4-after-reupgrade");
    const leftOnDisk = (appId: string) => filesOnDisk("/app/data", `-path '*${appId}*'`);
    const objectsAfterReUpgrade = yield* filesOnDisk(
      "/app/data/apps-host/objects",
      "-name '*.sqlite'",
    );
    yield* record("4-objects", { objectsBeforeRollback, objectsAfterReUpgrade });
    const appRows = (tables: typeof Inventory.Type, appId: string) =>
      Object.fromEntries(
        Object.entries(tables)
          .filter(([, table]) => (table.byApp?.[appId] ?? 0) > 0)
          .map(([name, table]) => [name, table.byApp![appId]!]),
      );
    const leftovers = {
      deleted: {
        rows: appRows(finalTables, deleted.id),
        files: yield* leftOnDisk(deleted.id),
      },
      replaced: {
        rows: appRows(finalTables, replaced.id),
        files: yield* leftOnDisk(replaced.id),
      },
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
      previous,
      image,
      before,
      afterUpgrade,
      afterRollback,
      rollbackNewApp,
      afterReUpgrade,
      newBefore,
      newAfter,
      oldMcp,
      underOldCode,
      afterOldActions,
      leftovers,
      diffs,
    });
    yield* Console.log(`upgrade-rollback evidence in ${evidenceDirectory}`);
    expect(diffs.upgrade.removed).toEqual([]);
    expect(diffs.upgrade.columnsChanged).toEqual([]);
    expect(diffs.upgradeIdle.removed).toEqual([]);
    expect(diffs.upgradeIdle.columnsChanged).toEqual([]);
    expect(rolledBackReady).toBe("ready");
    expect(afterReUpgrade.notes.body).toEqual(
      expect.arrayContaining(afterUpgrade.notes.body as Array<unknown>),
    );
    expect(afterReUpgrade.token.body).toEqual(before.token.body);
    expect(afterReUpgrade.page).toEqual(afterUpgrade.page);
    const replacedIsTodaysFormatEverywhere = {
      listedVersion: (
        afterOldActions.listed as Array<{ id: string; activeVersion: string | null }>
      ).find((app) => app.id === replaced.id)?.activeVersion,
      gotVersion: (afterOldActions.replacedGet.body as { activeVersion: string | null })
        .activeVersion,
    };
    expect(replacedIsTodaysFormatEverywhere.gotVersion).not.toBeNull();
    expect(replacedIsTodaysFormatEverywhere.listedVersion).toEqual(
      replacedIsTodaysFormatEverywhere.gotVersion,
    );
    expect(afterOldActions.replacedTodaysTool).toMatchObject({
      status: 409,
      body: { _tag: "AccountRequired" },
    });
    expect(
      JSON.stringify(afterOldActions.replacedNewFormatTool),
      "MCP no longer runs the replaced new-format app",
    ).not.toContain("replaced app's new-format row");
    const deletedVersions = `/app/data/apps-host/data/versions/${deleted.id}/`;
    expect(leftovers.deleted.rows).toEqual({ "public.hosted_tool_calls": 1 });
    expect(
      leftovers.deleted.files.map((file) => file.path.replace(/dpl_[\w-]+/u, "dpl_…")),
    ).toEqual([`${deletedVersions}.keep`, `${deletedVersions}dpl_….json`]);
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
    expect(afterOldActions.deletedListed).toBe(false);
    expect(afterOldActions.deletedGet.status).not.toBe(200);
    expect(afterOldActions.deletedNewFormatTool).toMatchObject({
      execution: { value: { ok: false, error: { kind: "UnknownTool" } } },
    });
    expect({ ...afterOldActions.deletedPage, location: "" }).toEqual({
      ...afterOldActions.neverExistedPage,
      location: "",
    });
    expect(newAfter.notes).toMatchObject({
      status: "completed",
      execution: { value: { ok: true, value: ["new format before the rollback"] } },
    });
    expect(newAfter.mine).toMatchObject({
      status: "completed",
      execution: { value: { ok: true, value: { ok: true } } },
    });
  }),
).pipe(Effect.provide(NodeServices.layer));

it.live(
  "an instance made by the last released image is upgraded to this build, rolled back, and upgraded again, and what each step does to today's state and to a new-format app",
  () => upgradeAndRollBack,
  60 * 60_000,
);
