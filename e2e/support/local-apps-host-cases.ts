import { expect } from "@effect/vitest";
import { Effect, Fiber, FileSystem, Redacted, Schedule, Schema } from "effect";
import { Api, body, type Session } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { gzipSync } from "fflate";
import { McpClient } from "../support/mcp-client.ts";
import { serverControl } from "../support/server-control.ts";
import { cpuBurnApp } from "../support/cpu-burn-app.ts";
import { Evidence } from "../support/evidence.ts";
import { appsManifest } from "../support/apps-release.ts";
import { readAppDirectory } from "../support/app-source.ts";
import {
  egressProbeFiles,
  expectEgressClosed,
  expectEgressOpen,
  listeningOrigins,
  ProbeResult,
  redirector,
} from "../support/app-egress.ts";
import { serverProcessFile } from "../support/managed-server.ts";
import { residentBytes } from "../support/host-processes.ts";
import { appsHostWorkerd } from "../support/apps-host-process.ts";
import { request as httpRequest } from "node:http";

export const Deployed = Schema.Struct({
  app: Schema.Struct({ id: Schema.String, slug: Schema.String, activeVersion: Schema.String }),
});
export const PublicPageDeployed = Schema.Struct({
  app: Schema.Struct({ id: Schema.String }),
  warnings: Schema.optional(
    Schema.Array(Schema.Struct({ code: Schema.String, message: Schema.String })),
  ),
});
export const Refused = Schema.Struct({
  _tag: Schema.Literal("VersionBuildFailed"),
  message: Schema.String,
});
export const Searched = Schema.Struct({
  items: Schema.Array(Schema.Struct({ path: Schema.String, input: Schema.String })),
});
export const Described = Schema.Struct({
  items: Schema.Array(Schema.Struct({ path: Schema.String, signature: Schema.String })),
});
export const Called = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(true),
    value: Schema.Struct({ path: Schema.String, ok: Schema.Literal(true), value: Schema.Unknown }),
  }),
});
export const Executed = Schema.Struct({
  execution: Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
});
export const SkillIndex = Schema.Struct({
  skills: Schema.Array(
    Schema.Struct({ name: Schema.String, app: Schema.Struct({ slug: Schema.String }) }),
  ),
});
export const SkillDocument = Schema.Struct({ content: Schema.String });
export const Runs = Schema.Array(Schema.Struct({ kind: Schema.String, detail: Schema.String }));
export const Reminder = Schema.Struct({ state: Schema.String });

export const exampleFiles = readAppDirectory("packages/apps-next/example");
export const HELD_OPEN_APP = `import { Effect, Stream } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
const server = { _meta: { "io.modelcontextprotocol/serverInfo": { name: "held-open", version: "1.0.0" } }, resultType: "complete", ttlMs: 0, cacheScope: "private" };
const handler = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const rpc = (yield* request.json) as { id?: string | number; method: string };
  if (rpc.id === undefined) return HttpServerResponse.empty({ status: 202 });
  const answer = (result: unknown) => ({ jsonrpc: "2.0", id: rpc.id, result: { ...server, ...(result as object) } });
  if (rpc.method === "server/discover")
    return HttpServerResponse.jsonUnsafe(answer({ supportedVersions: ["2026-07-28"], capabilities: { logging: {}, completions: {}, tools: { listChanged: false } } }));
  if (rpc.method === "tools/list")
    return HttpServerResponse.jsonUnsafe(answer({ tools: [{ name: "held", description: "Answers, then keeps its stream open", inputSchema: { type: "object", additionalProperties: false }, outputSchema: { type: "string" }, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true } }] }));
  if (rpc.method === "tools/call") {
    const event = "event: message\\ndata: " + JSON.stringify(answer({ content: [{ type: "text", text: JSON.stringify("answered while the stream stays open") }], structuredContent: "answered while the stream stays open", isError: false })) + "\\n\\n";
    return HttpServerResponse.stream(
      Stream.concat(Stream.make(new TextEncoder().encode(event)), Stream.never),
      { contentType: "text/event-stream" },
    );
  }
  return HttpServerResponse.jsonUnsafe(answer({}));
}).pipe(Effect.orDie);
export const app = HttpRouter.add("POST", "/mcp", handler);
`;

export const linkMemberKey = (
  session: Session,
  headers: Record<string, string>,
  app: string,
  token: string,
  label: string,
) =>
  Effect.gen(function* () {
    const connection = yield* body(
      Schema.Struct({ id: Schema.String }),
      yield* session.send(
        "POST",
        "/v1/account-connections",
        { owner: "local", target: { app, requirement: "work", scope: "user" } },
        headers,
      ),
    );
    const submitted = yield* session.send(
      "POST",
      "/v1/account-connections/submit",
      {
        connection: connection.id,
        owner: "local",
        method: "key",
        label,
        fields: { api_key: token },
      },
      headers,
    );
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
  });

export const shortcutSource = `import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
import { getCurrentVersion } from "effect/Version"

const Version = Tool.make("version", { success: Schema.String }).annotate(Tool.Readonly, true)
const Tools = Toolkit.make(Version)

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer({ version: () => Effect.succeed(getCurrentVersion()) })),
  Layer.provide(McpServer.layerHttpRequestScoped({ name: "shortcut", version: "1.0.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28] }))
)
`;
export const shortcutApp = (lockedSqlite?: string) => [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "shortcut",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  { path: "index.ts", content: shortcutSource },
  ...(lockedSqlite === undefined
    ? []
    : [
        {
          path: "bun.lock",
          content: JSON.stringify(
            {
              lockfileVersion: 1,
              workspaces: { "": { dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" } } },
              packages: {
                "@effect/sql-sqlite-do": [
                  `@effect/sql-sqlite-do@${lockedSqlite}`,
                  "",
                  {},
                  "sha512-x",
                ],
                effect: ["effect@4.1.6", "", {}, "sha512-y"],
              },
            },
            null,
            2,
          ),
        },
      ]),
];

export const fixtureTarball = (manifest: Record<string, unknown>) => {
  const body = Buffer.from(JSON.stringify(manifest));
  const header = Buffer.alloc(512);
  header.write("package/package.json", 0);
  header.write("0000644\0", 100);
  header.write("0000000\0", 108);
  header.write("0000000\0", 116);
  header.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124);
  header.write("00000000000\0", 136);
  header.write("        ", 148);
  header.write("0", 156);
  header.write("ustar\0", 257);
  header.write("00", 263);
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  const padding = Buffer.alloc((512 - (body.length % 512)) % 512);
  return Buffer.from(
    gzipSync(new Uint8Array(Buffer.concat([header, body, padding, Buffer.alloc(1024)]))),
  );
};

export const dependenciesSource = `import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
import { getCurrentVersion } from "effect/Version"
import ms from "ms"
import { nanoid } from "nanoid"
import pc from "picocolors"

const Version = Tool.make("version", { success: Schema.String }).annotate(Tool.Readonly, true)
const Tools = Toolkit.make(Version)

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer({ version: () => Effect.succeed([getCurrentVersion(), ms("2h"), nanoid().length, pc.red("x").length > 0].join(" ")) })),
  Layer.provide(McpServer.layerHttpRequestScoped({ name: "dependencies", version: "1.0.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28] }))
)
`;
export const appWithDependencies = (extra: Record<string, string>, source = shortcutSource) => [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "with-dependencies",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6", ...extra },
    }),
  },
  { path: "index.ts", content: source },
];

export type Arrival = { readonly at: number; readonly text: string; readonly bytes: Uint8Array };
export const appAddress = (
  origin: string,
  app: string,
  path: string,
  headers: Record<string, string> = {},
  send?: { readonly method: string; readonly body: Uint8Array },
) =>
  Effect.callback<
    {
      readonly status: number;
      readonly headers: Readonly<Record<string, string | string[] | undefined>>;
      readonly chunks: ReadonlyArray<Arrival>;
    },
    Error
  >((resume) => {
    const server = new URL(origin);
    const chunks: Array<Arrival> = [];
    const sent = httpRequest(
      {
        host: server.hostname,
        port: server.port,
        path,
        method: send?.method ?? "GET",
        headers: {
          ...headers,
          host: `${app.replace(/^app_/u, "app-")}.localhost:${server.port}`,
        },
      },
      (response) => {
        response.on("data", (chunk: Buffer) =>
          chunks.push({
            at: performance.now(),
            text: chunk.toString("utf8"),
            bytes: new Uint8Array(chunk),
          }),
        );
        response.on("end", () =>
          resume(
            Effect.succeed({
              status: response.statusCode ?? 0,
              headers: response.headers,
              chunks,
            }),
          ),
        );
      },
    );
    sent.on("error", (error) => resume(Effect.fail(error)));
    sent.end(send?.body);
  });

export const streamFrom = (origin: string, app: string, path: string) =>
  Effect.callback<{ readonly ended: "normally" | "aborted"; readonly lines: number }>((resume) => {
    const target = new URL(origin);
    let lines = 0;
    let settled = false;
    const settle = (ended: "normally" | "aborted") => {
      if (settled) return;
      settled = true;
      resume(Effect.succeed({ ended, lines }));
    };
    const sent = httpRequest(
      {
        hostname: target.hostname,
        port: target.port,
        path,
        method: "GET",
        headers: { host: `${app.replace(/^app_/u, "app-")}.localhost:${target.port}` },
      },
      (response) => {
        response.on("data", (chunk: Buffer) => {
          lines += chunk
            .toString()
            .split("\n")
            .filter((line) => line !== "").length;
        });
        response.on("aborted", () => settle("aborted"));
        response.on("error", () => settle("aborted"));
        response.on("end", () => settle(response.complete ? "normally" : "aborted"));
      },
    );
    sent.on("error", () => settle("aborted"));
    sent.end();
  });

export type Connected = Effect.Success<ReturnType<McpClient["Service"]["connect"]>>;
export const connect = (
  mcp: McpClient["Service"],
  target: { readonly apiKey: Redacted.Redacted<string> },
  label: string,
  mode?: "automatic",
) => mcp.connect(target.apiKey, label, mode === undefined ? {} : { mode });
export const PendingApproval = Schema.Struct({
  status: Schema.Literal("approval-required"),
  requestId: Schema.String,
});
export const approvalBoundSource =
  'import { Access, McpServer } from "apps";\nimport { Effect, Layer } from "effect";\nimport { McpProtocol, McpSchema } from "effect/ai";\nimport { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";\nexport const access = Access.declare({ public: ["/change-act"] });\nconst versions = { act: 1, decide: 1 };\nconst revisionOf = (name: "act" | "decide") => `${name}-r${versions[name]}`;\nconst sentRevision = Effect.map(HttpServerRequest.HttpServerRequest, (request) => {\n  const call = JSON.parse(request.headers["x-executor-call"] ?? "{}");\n  return typeof call.revision === "string" ? call.revision : undefined;\n});\nconst answer = (text: string, isError: boolean) =>\n  new McpSchema.CallToolResult({ isError, content: [{ type: "text", text }] });\nconst catalog = McpServer.toolCatalog({\n  list: Effect.sync(() => [\n    new McpSchema.Tool({\n      name: "act",\n      description: "Acts",\n      inputSchema: { type: "object" },\n      _meta: { "io.executor/revision": revisionOf("act") },\n    }),\n    new McpSchema.Tool({\n      name: "decide",\n      description: "Acts once the app decides",\n      inputSchema: { type: "object" },\n      _meta: { "io.executor/approval": "per-call" },\n    }),\n  ]),\n  approval: (name) =>\n    name !== "decide"\n      ? Effect.succeed(undefined)\n      : Effect.sync(() => {\n          const decided = { approval: "allow" as const, revision: revisionOf("decide") };\n          versions.decide = 2;\n          return decided;\n        }),\n  call: (name) =>\n    name !== "act" && name !== "decide"\n      ? Effect.succeed(undefined)\n      : Effect.map(sentRevision, (sent) =>\n          sent !== undefined && sent !== revisionOf(name)\n            ? answer(`The tool ${name} changed since it was listed`, true)\n            : answer(`ran ${revisionOf(name)}`, false),\n        ),\n}).pipe(\n  Layer.provide(\n    McpServer.layerHttpRequestScoped({ name: "bound", version: "1.0.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28] }),\n  ),\n);\nconst changeAct = HttpRouter.add(\n  "GET",\n  "/change-act",\n  Effect.sync(() => {\n    versions.act = 2;\n    return HttpServerResponse.text("changed");\n  }),\n);\nexport const app = Layer.mergeAll(catalog, changeAct);\n';

export const approving = (client: Connected, label: string, name: string, args: unknown) =>
  Effect.gen(function* () {
    let result = yield* client.use(label, (client, signal) =>
      client.callTool({ name, arguments: args as Record<string, unknown> }, undefined, { signal }),
    );
    for (let round = 1; round <= 5; round++) {
      const pending = Schema.decodeUnknownOption(PendingApproval)(result.structuredContent);
      if (pending._tag === "None") return result;
      const requestId = pending.value.requestId;
      result = yield* client.use(`${label}: approve`, (client, signal) =>
        client.callTool(
          { name: "resume", arguments: { requestId, response: { action: "accept", content: {} } } },
          undefined,
          { signal },
        ),
      );
    }
    return result;
  });

export const todaysApp = [
  {
    path: "index.ts",
    content: 'import { defineApp } from "apps"; export default defineApp({}, async () => ({}));',
  },
  appsManifest,
];

export const RestartRows = Schema.Struct({
  calls: Schema.Array(
    Schema.Struct({
      name: Schema.NullOr(Schema.String),
      outcome: Schema.String,
      error: Schema.NullOr(
        Schema.Struct({ tag: Schema.NullOr(Schema.String), message: Schema.NullOr(Schema.String) }),
      ),
    }),
  ),
});

export const wakesAfterHostRestart = (
  name: string,
  expectedRows: ReadonlyArray<string>,
  withLoadedApp: boolean,
) =>
  Effect.gen(function* () {
    const api = yield* Api,
      target = yield* Target,
      mcp = yield* McpClient,
      evidence = yield* Evidence;
    const fs = yield* FileSystem.FileSystem;
    const session = yield* api.session();
    const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
    const created = yield* session.send(
      "POST",
      "/v1/apps/deploy",
      {
        owner: "local",
        name: name,
        files: yield* Effect.forEach(yield* exampleFiles, (file) =>
          file.path !== "index.ts"
            ? Effect.succeed(file)
            : file.content.includes("SummaryLive, Tick);")
              ? Effect.succeed({
                  ...file,
                  content: file.content.replace("SummaryLive, Tick);", "SummaryLive);"),
                })
              : Effect.die(new Error("The example's layer no longer ends with its Tick job")),
        ),
      },
      headers,
    );
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const { app } = yield* body(Deployed, created);
    yield* Effect.addFinalizer(() =>
      session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
    );
    const client = yield* mcp.connect(target.apiKey, "local-apps-host-restart");
    const started = yield* approving(client, "Start a reminder", "call", {
      calls: {
        path: `tools[${JSON.stringify(app.slug)}].start_reminder`,
        input: { id: "across", seconds: 90 },
      },
    });
    yield* Schema.decodeUnknownEffect(Called)(started.structuredContent);
    const Runs = Schema.Struct({
      runs: Schema.Array(Schema.Struct({ status: Schema.String, payload: Schema.Unknown })),
    });
    const reminder = Effect.flatMap(
      session.send(
        "GET",
        `/api/apps/${app.id}/runs?kind=workflow&name=Reminder`,
        undefined,
        headers,
      ),
      (response) => body(Runs, response),
    ).pipe(
      Effect.map(
        (page) =>
          page.runs.find((run) => (run.payload as { id?: string } | null)?.id === "across")?.status,
      ),
    );
    yield* reminder.pipe(
      Effect.flatMap((status) =>
        status === "sleeping" ? Effect.void : Effect.fail(new Error(`The reminder is ${status}`)),
      ),
      Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 60 }),
    );
    yield* serverControl("restart");
    const Loads = Schema.Struct({
      calls: Schema.Array(
        Schema.Struct({
          name: Schema.NullOr(Schema.String),
          startedAt: Schema.String,
          durationMs: Schema.Number,
        }),
      ),
    });
    yield* Effect.flatMap(
      session.send("GET", `/api/apps/${app.id}/records/calls?kind=internal`, undefined, headers),
      (response) => body(Loads, response),
    ).pipe(
      Effect.flatMap((page) => {
        const last = (name: string) =>
          Math.max(
            0,
            ...page.calls
              .filter((row) => row.name === name)
              .map((row) => Date.parse(row.startedAt) + row.durationMs),
          );
        return last("let go") > last("starting")
          ? Effect.void
          : Effect.fail(new Error("the host has not let the app go since it last loaded it"));
      }),
      Effect.retry({ schedule: Schedule.spaced("1 second"), times: 60 }),
    );
    const streaming = withLoadedApp
      ? yield* Effect.gen(function* () {
          const example = yield* exampleFiles;
          const manifest = example.find((file) => file.path === "package.json");
          if (manifest === undefined)
            return yield* Effect.die(new Error("The example has no package.json"));
          const deployed = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name: `${name} streaming`,
              files: [
                manifest,
                {
                  path: "index.ts",
                  content: `import { Access } from "apps";
import { Effect, Schedule, Stream } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/stream"] });
export const app = HttpRouter.add(
  "GET",
  "/stream",
  Effect.succeed(
    HttpServerResponse.stream(
      Stream.range(1, 600).pipe(
        Stream.schedule(Schedule.spaced("100 millis")),
        Stream.map((line) => new TextEncoder().encode("line " + line + "\\n")),
      ),
      { contentType: "text/plain" },
    ),
  ),
);
`,
                },
              ],
            },
            headers,
          );
          expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
          const loaded = (yield* body(Deployed, deployed)).app;
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${loaded.id}`, undefined, headers).pipe(Effect.orDie),
          );
          const reading = yield* Effect.forkChild(
            streamFrom(target.metadata.origin, loaded.id, "/stream"),
          );
          yield* Effect.sleep("1 second");
          return { app: loaded, reading };
        })
      : undefined;
    const pid = yield* appsHostWorkerd(target.directory);
    process.kill(pid, "SIGKILL");
    const cut = streaming === undefined ? undefined : yield* Fiber.join(streaming.reading);
    yield* reminder.pipe(
      Effect.flatMap((now) =>
        now === "completed" ? Effect.void : Effect.fail(new Error(`The reminder is ${now}`)),
      ),
      Effect.delay("85 seconds"),
      Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 30 }),
      Effect.ignore,
    );
    const status = yield* reminder;
    const rowsOf = (id: string) =>
      Effect.flatMap(
        session.send("GET", `/api/apps/${id}/records/calls?kind=internal`, undefined, headers),
        (response) => body(RestartRows, response),
      ).pipe(Effect.map((page) => page.calls.filter((row) => row.name === "app host restarted")));
    const rows = yield* Effect.flatMap(
      session.send("GET", `/api/apps/${app.id}/records/calls?kind=internal`, undefined, headers),
      (response) => Effect.succeed(response.body),
    );
    const idleRows = yield* rowsOf(app.id);
    const loadedRows = streaming === undefined ? [] : yield* rowsOf(streaming.app.id);
    const log = yield* fs.readFileString(`${target.directory}/server.log`);
    const line = log
      .split("\n")
      .find((entry) => entry.includes("The app host's process exited and was restarted"));
    yield* evidence.json("host-restart.json", {
      pid,
      status,
      rows,
      line,
      idleRows,
      loadedRows,
      cut,
    });
    expect(status, "the reminder woke without a request reaching the app").toBe("completed");
    expect(line, "the restart leaves a line in the server's log").toBeDefined();
    for (const row of expectedRows) expect(JSON.stringify(rows)).toContain(row);
    expect(idleRows, "the app let go before the restart: one row, nothing lost").toMatchObject([
      { outcome: "ok", error: { message: expect.stringContaining("was not loaded") } },
    ]);
    if (streaming !== undefined) {
      expect(cut?.ended, "the stream open when workerd died ends as an abort").toBe("aborted");
      expect(
        loadedRows,
        "the app loaded when workerd died: one row, its open requests lost",
      ).toMatchObject([{ outcome: "crashed", error: { tag: "AppHostRestarted" } }]);
    }
  }).pipe(Effect.provide(McpClient.layer));

export const publicPageApp = (name: string, declared: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const api = yield* Api,
      target = yield* Target;
    const session = yield* api.session();
    const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
    const example = yield* exampleFiles;
    const manifest = example.find((file) => file.path === "package.json");
    if (manifest === undefined)
      return yield* Effect.die(new Error("The example has no package.json"));
    const created = yield* session.send(
      "POST",
      "/v1/apps/deploy",
      {
        owner: "local",
        name,
        files: [
          manifest,
          {
            path: "index.ts",
            content: `import { Access } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ${JSON.stringify(declared)} });
export const app = HttpRouter.add("GET", "/assets/members.json", Effect.succeed(HttpServerResponse.text("members only route")));
`,
          },
          {
            path: "ui/dist/index.html",
            content:
              '<!doctype html><title>Public page</title><img src="logo.png" alt=""><script type="module" src="/assets/app.js"></script>\n',
          },
          { path: "ui/dist/assets/app.js", content: "export const page = 'public';\n" },
          { path: "ui/dist/logo.png", content: "public logo\n" },
          { path: "ui/dist/members.txt", content: "members only file\n" },
          {
            path: "ui/dist/members.HTML",
            content: "<!doctype html><p>members only document</p>\n",
          },
        ],
      },
      headers,
    );
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const deployed = yield* body(PublicPageDeployed, created);
    yield* Effect.addFinalizer(() =>
      session.send("DELETE", `/v1/apps/${deployed.app.id}`, undefined, headers).pipe(Effect.orDie),
    );
    const anonymous = (path: string) =>
      appAddress(target.metadata.origin, deployed.app.id, path).pipe(
        Effect.map((reply) => ({
          path,
          status: reply.status,
          text: reply.chunks.map((chunk) => chunk.text).join(""),
        })),
      );
    return { deployed, anonymous };
  });

export const counterApp = (name: string) => `import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { SqlClient } from "effect/sql";
const Bump = Tool.make("bump", { description: "Counts one more", success: Schema.Number });
const Count = Tool.make("count", { description: "Reads the count", success: Schema.Number }).annotate(Tool.Readonly, true);
const Tools = Toolkit.make(Bump, Count);
const counted = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql\`CREATE TABLE IF NOT EXISTS bumps (at INTEGER)\`;
  const rows = yield* sql\`SELECT count(*) AS n FROM bumps\`;
  return Number((rows[0] as { n: number }).n);
});
export const app = McpServer.layerHttpRequestScoped({
  name: "${name}",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
  registrations: McpServer.toolkit(Tools).pipe(
    Layer.provide(
      Tools.toLayer({
        bump: () =>
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql\`CREATE TABLE IF NOT EXISTS bumps (at INTEGER)\`;
            yield* sql\`INSERT INTO bumps VALUES (\${Date.now()})\`;
            return yield* counted;
          }).pipe(Effect.orDie),
        count: () => counted.pipe(Effect.orDie),
      }),
    ),
  ),
});
`;

export const abortedCallSetup = (label: string) =>
  Effect.gen(function* () {
    const api = yield* Api,
      target = yield* Target,
      mcp = yield* McpClient;
    const session = yield* api.session();
    const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
    const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
    if (manifest === undefined)
      return yield* Effect.die(new Error("The example has no package.json"));
    const deploy = (name: string) =>
      Effect.gen(function* () {
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: `${label} ${name} ${crypto.randomUUID().slice(0, 8)}`,
            files: [manifest, { path: "index.ts", content: counterApp(name) }],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        return app;
      });
    const client = yield* mcp.connect(
      target.apiKey,
      `local-apps-host-${label.toLowerCase().replaceAll(" ", "-")}`,
    );
    const call = (app: { readonly slug: string }, tool: string) =>
      Effect.map(
        approving(client, `Call ${tool}`, "call", {
          calls: { path: `tools[${JSON.stringify(app.slug)}].${tool}`, input: {} },
        }),
        (result) => JSON.stringify(result.structuredContent),
      );
    const Rows = Schema.Struct({ rows: Schema.Array(Schema.Array(Schema.Unknown)) });
    const rows = (app: { readonly id: string }) =>
      Effect.flatMap(
        session.send(
          "POST",
          `/api/apps/${app.id}/records/query`,
          {
            sql: "SELECT name, outcome, via, error_tag FROM records_invocations WHERE kind = 'tool' ORDER BY started_at",
          },
          headers,
        ),
        (response) => body(Rows, response),
      ).pipe(Effect.map((found) => found.rows));
    return { deploy, call, rows };
  });

export const egress = (closed: boolean) =>
  Effect.gen(function* () {
    const api = yield* Api,
      target = yield* Target,
      mcp = yield* McpClient,
      evidence = yield* Evidence;
    const helper = yield* redirector;
    if (closed) {
      yield* serverControl("stop");
      yield* serverControl("environment", 200, {
        EXECUTOR_URL_ALLOW_HTTP_ORIGINS: JSON.stringify([helper.origin]),
      });
      yield* serverControl("start");
    }
    const session = yield* api.session();
    const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
    const example = yield* exampleFiles;
    const manifest = example.find((file) => file.path === "package.json");
    if (manifest === undefined)
      return yield* Effect.die(new Error("The example has no package.json"));
    const created = yield* session.send(
      "POST",
      "/v1/apps/deploy",
      { owner: "local", name: "Egress probe", files: egressProbeFiles(manifest) },
      headers,
    );
    expect(created.status).toBe(200);
    const { app } = yield* body(Deployed, created);
    yield* Effect.addFinalizer(() =>
      session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
    );
    const client = yield* mcp.connect(target.apiKey, "local-apps-host-egress");
    const probe = (url: string) =>
      Effect.flatMap(
        approving(client, `Fetch ${url} from the app`, "call", {
          calls: { path: `tools[${JSON.stringify(app.slug)}].probe`, input: { url } },
        }),
        (result) =>
          Schema.decodeUnknownEffect(
            Schema.Struct({
              execution: Schema.Struct({ value: Schema.Struct({ value: ProbeResult }) }),
            }),
          )(result.structuredContent),
      ).pipe(Effect.map((called) => called.execution.value.value));
    const executor = new URL(target.metadata.origin).origin;
    const listeners = yield* listeningOrigins(`${target.directory}/${serverProcessFile}`);
    yield* evidence.json("listeners.json", listeners);
    const others = listeners.filter(
      (listener) => new URL(listener.origin).port !== new URL(executor).port,
    );
    const collector = others
      .filter((listener) => listener.process.startsWith("executor-collec"))
      .map((listener) => listener.origin);
    const control = others
      .filter((listener) => !listener.process.startsWith("executor-collec"))
      .map((listener) => listener.origin);
    expect(control.length, "the host's own listening ports were found").toBeGreaterThan(0);
    const places = {
      executor,
      allowedOrigin: helper.origin,
      control: closed ? [...control, ...collector] : control,
      unauthenticated: closed ? [] : collector,
    };
    const seen = closed
      ? yield* expectEgressClosed(probe, places)
      : yield* expectEgressOpen(probe, places, (seen) =>
          evidence.json("egress-open-seen.json", { places, seen }),
        );
    yield* evidence.json(closed ? "egress-closed.json" : "egress-open.json", { places, seen });
  }).pipe(Effect.provide(McpClient.layer));

export const bounds = Effect.gen(function* () {
  const api = yield* Api,
    target = yield* Target;
  const session = yield* api.session();
  const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
  const example = yield* exampleFiles;
  const manifest = example.find((file) => file.path === "package.json");
  if (manifest === undefined)
    return yield* Effect.die(new Error("The example has no package.json"));
  const source = (
    job: "fails" | "every second" | "none",
  ) => `import { Cron, Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { ClusterCron } from "effect/cluster";
const Ping = Tool.make("ping", { description: "Answer pong", success: Schema.String }).annotate(Tool.Readonly, true);
const Tools = Toolkit.make(Ping);
const Mcp = McpServer.layerHttpRequestScoped({
  name: "bounds",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
  registrations: McpServer.toolkit(Tools).pipe(Layer.provide(Tools.toLayer({ ping: () => Effect.succeed("pong") }))),
});
${
  job === "none"
    ? "export const app = Mcp;"
    : `const Job = ClusterCron.make({
  name: "job",
  cron: Cron.parseUnsafe(${JSON.stringify(job === "fails" ? "*/5 * * * * *" : "* * * * * *")}, "UTC"),
  execute: ${job === "fails" ? 'Effect.die(new Error("This job always fails"))' : "Effect.void"},
});
export const app = Layer.mergeAll(Mcp, Job);`
}
`;
  const deploy = (name: string, job: "fails" | "every second" | "none") =>
    Effect.gen(function* () {
      const created = yield* session.send(
        "POST",
        "/v1/apps/deploy",
        { owner: "local", name, files: [manifest, { path: "index.ts", content: source(job) }] },
        headers,
      );
      expect(created.status).toBe(200);
      const { app } = yield* body(Deployed, created);
      yield* Effect.addFinalizer(() =>
        session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
      );
      return app;
    });
  const Calls = Schema.Struct({
    calls: Schema.Array(
      Schema.Struct({
        kind: Schema.String,
        name: Schema.NullOr(Schema.String),
        via: Schema.NullOr(Schema.String),
        outcome: Schema.String,
        startedAt: Schema.Unknown,
        durationMs: Schema.Number,
        error: Schema.NullOr(
          Schema.Struct({
            tag: Schema.NullOr(Schema.String),
            message: Schema.NullOr(Schema.String),
          }),
        ),
      }),
    ),
  });
  const calls = (app: string, query: string) =>
    Effect.flatMap(
      session.send("GET", `/api/apps/${app}/records/calls?${query}`, undefined, headers),
      (response) => body(Calls, response),
    ).pipe(Effect.map((page) => page.calls));
  const until = <A>(check: Effect.Effect<A | undefined, unknown>, what: string) =>
    check.pipe(
      Effect.flatMap((value) =>
        value === undefined ? Effect.fail(`not yet: ${what}`) : Effect.succeed(value),
      ),
      Effect.retry({ schedule: Schedule.spaced("1 second"), times: 60 }),
    );
  return { deploy, calls, until };
});

export const isolateCalls = (name: string, restart = false) =>
  Effect.gen(function* () {
    const api = yield* Api,
      target = yield* Target,
      mcp = yield* McpClient;
    const session = yield* api.session();
    const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
    const created = yield* session.send(
      "POST",
      "/v1/apps/deploy",
      { owner: "local", name, files: cpuBurnApp },
      headers,
    );
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const { app } = yield* body(Deployed, created);
    yield* Effect.addFinalizer(() =>
      session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
    );
    let client = yield* mcp.connect(target.apiKey, `local-apps-host-${app.slug}`);
    const copy = (label: string) =>
      Effect.flatMap(
        approving(client, label, "call", {
          calls: { path: `tools[${JSON.stringify(app.slug)}].copy`, input: {} },
        }),
        (answered) => Schema.decodeUnknownEffect(Called)(answered.structuredContent),
      ).pipe(Effect.map((called) => String(called.execution.value.value)));
    const Rows = Schema.Struct({
      calls: Schema.Array(
        Schema.Struct({
          name: Schema.NullOr(Schema.String),
          reference: Schema.NullOr(Schema.String),
          error: Schema.NullOr(Schema.Struct({ tag: Schema.NullOr(Schema.String) })),
        }),
      ),
    });
    const newIsolates = Effect.flatMap(
      session.send(
        "GET",
        `/api/apps/${app.id}/records/calls?kind=internal&limit=100`,
        undefined,
        headers,
      ),
      (response) => body(Rows, response),
    ).pipe(
      Effect.map((page) => page.calls.filter((row) => row.name === "started in a new isolate")),
    );
    yield* Effect.sleep("6 seconds");
    const first = yield* copy("The first copy after the deploy's was let go");
    const afterFirst = yield* newIsolates;
    if (restart) {
      yield* serverControl("restart");
      client = yield* mcp.connect(target.apiKey, `local-apps-host-${app.slug}-restarted`);
    } else yield* Effect.sleep("6 seconds");
    const second = yield* copy("The next copy, after the host let the first go");
    const afterSecond = yield* newIsolates;
    return { first, second, afterFirst, afterSecond };
  });

export const idleMeasured = (held: boolean) =>
  Effect.gen(function* () {
    const api = yield* Api,
      target = yield* Target,
      mcp = yield* McpClient,
      evidence = yield* Evidence;
    const session = yield* api.session();
    const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
    const example = yield* exampleFiles;
    const manifest = example.find((file) => file.path === "package.json");
    if (manifest === undefined)
      return yield* Effect.die(new Error("The example has no package.json"));
    const source = `import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
let copy: string | undefined;
const Ping = Tool.make("ping", { description: "Answer this copy's id", success: Schema.String }).annotate(Tool.Readonly, true);
const Tools = Toolkit.make(Ping);
export const app = McpServer.layerHttpRequestScoped({
  name: "idle",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
  registrations: McpServer.toolkit(Tools).pipe(Layer.provide(Tools.toLayer({ ping: () => Effect.sync(() => (copy ??= crypto.randomUUID())) }))),
});
`;
    const apps = yield* Effect.forEach(
      Array.from({ length: 20 }, (_, index) => index),
      (index) =>
        Effect.gen(function* () {
          const created = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name: `Idle ${index + 1}`,
              files: [manifest, { path: "index.ts", content: source }],
            },
            headers,
          );
          expect(created.status, JSON.stringify(created.body)).toBe(200);
          const { app } = yield* body(Deployed, created);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          return app;
        }),
    );
    const client = yield* mcp.connect(target.apiKey, "local-apps-host-idle");
    const pid = yield* appsHostWorkerd(target.directory);
    const ping = (app: (typeof apps)[number], round: string) =>
      Effect.gen(function* () {
        const started = Date.now();
        const answered = yield* Effect.flatMap(
          approving(client, `Ping ${app.slug} ${round}`, "call", {
            calls: { path: `tools[${JSON.stringify(app.slug)}].ping`, input: {} },
          }),
          (result) => Schema.decodeUnknownEffect(Called)(result.structuredContent),
        );
        return { ms: Date.now() - started, copy: answered.execution.value.value };
      });
    const before = yield* residentBytes(pid);
    const first = yield* Effect.forEach(apps, (app) => ping(app, "first"));
    const loaded = yield* residentBytes(pid);
    yield* Effect.sleep("15 seconds");
    const paused = yield* residentBytes(pid);
    const again = yield* Effect.forEach(apps, (app) => ping(app, "after the pause"));
    const ms = (times: ReadonlyArray<number>) => {
      const sorted = times.toSorted((a, b) => a - b);
      return {
        p50: sorted[Math.floor(sorted.length / 2)],
        max: sorted[sorted.length - 1],
        all: times,
      };
    };
    const sameCopy = apps.map((_, index) => first[index]?.copy === again[index]?.copy);
    yield* evidence.json("idle.json", {
      held,
      memory: { before, loaded, paused, after: yield* residentBytes(pid) },
      first: ms(first.map((answer) => answer.ms)),
      again: ms(again.map((answer) => answer.ms)),
      sameCopy,
    });
    expect(
      sameCopy,
      held
        ? "each app answered after the pause from the copy that answered first"
        : "each app answered after the pause from a new copy",
    ).toEqual(apps.map(() => held));
  }).pipe(Effect.provide(McpClient.layer));
