import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Config, Effect, FileSystem, Schedule, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { createServer as createHttpServer } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { driver } from "../support/platform.ts";

const dependenciesSource = `import { Effect, Layer, Schema } from "effect"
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

const appWithDependencies = [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "with-dependencies",
      private: true,
      type: "module",
      dependencies: {
        apps: "2.0.0-next.4",
        effect: "4.1.6",
        ms: "2.1.3",
        nanoid: "3.3.20",
        picocolors: "1.1.1",
      },
    }),
  },
  { path: "index.ts", content: dependenciesSource },
];

const freePort = driver(
  "allocate a port",
  () =>
    new Promise<number>((resolve, reject) => {
      const listener = createServer();
      listener.once("error", reject);
      listener.listen(0, "127.0.0.1", () => {
        const address = listener.address();
        listener.close(() =>
          address === null || typeof address === "string"
            ? reject(new Error("No port"))
            : resolve(address.port),
        );
      });
    }),
);

const Called = Schema.Struct({
  execution: Schema.Struct({
    value: Schema.Struct({ ok: Schema.Literal(true), value: Schema.String }),
  }),
});

const shippedShortcut = Effect.scoped(
  Effect.gen(function* () {
    const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fs = yield* FileSystem.FileSystem;
    const image = yield* Config.String("EXECUTOR_E2E_DOCKER_IMAGE");
    const evidenceDirectory = yield* Config.String("EXECUTOR_E2E_SHORTCUT_EVIDENCE").pipe(
      Config.withDefault(`/tmp/executor-shipped-shortcut-${randomBytes(4).toString("hex")}`),
    );
    yield* fs.makeDirectory(evidenceDirectory, { recursive: true });
    const record = (name: string, value: unknown) =>
      fs.writeFileString(`${evidenceDirectory}/${name}.json`, JSON.stringify(value, null, 2));
    const docker = (args: ReadonlyArray<string>) =>
      processes.string(ChildProcess.make("docker", args, { extendEnv: true, stderr: "pipe" }), {
        includeStderr: true,
      });

    const hits: Array<string> = [];
    const registryPort = yield* freePort;
    const upstream = "https://registry.npmjs.org/";
    const registryOrigin = `http://127.0.0.1:${registryPort}/`;
    const registry = createHttpServer((request, response) => {
      const path = (request.url ?? "/").replace(/\/{2,}/gu, "/");
      hits.push(path);
      const name = decodeURIComponent(path.slice(1)).split("/-/")[0] ?? "";
      if (name === "effect" || name.startsWith("@effect/")) {
        response.statusCode = 404;
        response.end();
        return;
      }
      void fetch(`${upstream}${path.slice(1)}`, {
        headers: { accept: request.headers.accept ?? "application/json" },
      }).then(
        (answer) => {
          response.statusCode = answer.status;
          const type = answer.headers.get("content-type") ?? "";
          response.setHeader("content-type", type);
          return type.includes("json")
            ? answer.text().then((text) => response.end(text.replaceAll(upstream, registryOrigin)))
            : answer.arrayBuffer().then((bytes) => response.end(Buffer.from(bytes)));
        },
        () => {
          response.statusCode = 502;
          response.end();
        },
      );
    });
    yield* Effect.acquireRelease(
      driver(
        "start the recording registry",
        () =>
          new Promise<void>((resolve, reject) => {
            registry.once("error", reject);
            registry.listen(registryPort, "127.0.0.1", () => resolve());
          }),
      ),
      () => Effect.sync(() => registry.close()),
    );

    const id = `executor-shipped-shortcut-${randomBytes(4).toString("hex")}`;
    const port = yield* freePort;
    const address = `http://127.0.0.1:${port}`;
    const origin = `http://localhost:${port}`;
    yield* Effect.acquireRelease(docker(["volume", "create", id]), () =>
      docker(["volume", "rm", "--force", id]).pipe(Effect.ignore),
    );
    const logs = docker(["logs", id]).pipe(Effect.orElseSucceed(() => ""));
    yield* Effect.acquireRelease(
      docker([
        "run",
        "--detach",
        "--name",
        id,
        "--init",
        "--network",
        "host",
        "--volume",
        `${id}:/app/data`,
        "--env",
        `PORT=${port}`,
        "--env",
        "HOST=127.0.0.1",
        "--env",
        `BETTER_AUTH_URL=${origin}`,
        "--env",
        `BETTER_AUTH_SECRET=${randomBytes(32).toString("hex")}`,
        "--env",
        `EXECUTOR_ENCRYPTION_KEY=${randomBytes(32).toString("hex")}`,
        "--env",
        `EXECUTOR_NPM_REGISTRY=${registryOrigin}`,
        "--env",
        "DO_NOT_TRACK=1",
        "--env",
        "EXECUTOR_APPS_PLATFORM=true",
        image,
      ]),
      () =>
        Effect.gen(function* () {
          yield* fs
            .writeFileString(`${evidenceDirectory}/container.log`, yield* logs)
            .pipe(Effect.ignore);
          yield* docker(["rm", "--force", id]).pipe(Effect.ignore);
        }),
    );

    let cookie = "";
    const request = (method: string, route: string, data?: unknown) =>
      driver(`${method} ${route}`, () =>
        fetch(`${address}${route}`, {
          method,
          headers: {
            origin,
            "content-type": "application/json",
            ...(cookie === "" ? {} : { cookie }),
          },
          ...(data === undefined ? {} : { body: JSON.stringify(data) }),
        }),
      ).pipe(
        Effect.flatMap((response) =>
          driver(`read ${route}`, () => response.text()).pipe(
            Effect.map((text) => ({
              status: response.status,
              body: Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))(text).pipe(
                (found) => (found._tag === "Some" ? found.value : text),
              ),
              setCookie: response.headers.getSetCookie(),
            })),
          ),
        ),
      );
    yield* request("GET", "/health").pipe(
      Effect.flatMap((response) =>
        response.status === 200 ? Effect.void : Effect.fail("not ready" as const),
      ),
      Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 360 }),
    );
    const setup = yield* request("POST", "/api/auth/self-host/setup", {
      name: "Shortcut Owner",
      email: "shortcut-owner@example.test",
      password: "Synthetic-release-password-123!",
      organizationName: "Shortcut lab",
    });
    expect(setup.status, JSON.stringify(setup.body)).toBe(200);
    cookie = setup.setCookie.map((part) => part.split(";")[0]).join("; ");
    const organization = (
      (yield* request("GET", "/api/auth/organization/list")).body as Array<{ id: string }>
    )[0]!;
    const prefix = `/api/organizations/${organization.id}`;

    const deployed = yield* request("POST", `${prefix}/apps/deploy`, {
      name: "Covered and three others",
      files: appWithDependencies,
    });
    yield* record("deploy", { status: deployed.status, body: deployed.body, hits });
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
    expect(
      hits.filter((hit) => /^\/(?:effect|@effect)/u.test(decodeURIComponent(hit))),
      "the covered packages were never asked for",
    ).toEqual([]);
    expect(
      hits.some((hit) => decodeURIComponent(hit).startsWith("/nanoid")),
      "the other dependencies came from the registry",
    ).toBe(true);
    const slug = (deployed.body as { slug: string }).slug;

    const issued = yield* request("POST", "/api/auth/api-key/create", { name: "Shortcut agent" });
    const key = (issued.body as { key: string }).key;
    const client = yield* Effect.acquireRelease(
      Effect.gen(function* () {
        const opened = new Client({ name: "shipped-shortcut", version: "1" });
        const transport: Omit<StreamableHTTPClientTransport, "sessionId"> =
          new StreamableHTTPClientTransport(new URL(`${address}/mcp`), {
            requestInit: {
              headers: {
                authorization: `Bearer ${key}`,
                "x-executor-organization": organization.id,
              },
            },
          });
        yield* driver("connect over MCP", () => opened.connect(transport));
        return opened;
      }),
      (opened) => driver("close MCP client", () => opened.close()).pipe(Effect.ignore),
    );
    const answered = yield* driver("call the app's tool", () =>
      client.callTool({
        name: "call",
        arguments: { calls: { path: `tools[${JSON.stringify(slug)}].version`, input: {} } },
      }),
    ).pipe(
      Effect.flatMap((answer) => Schema.decodeUnknownEffect(Called)(answer.structuredContent)),
      Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 30 }),
    );
    yield* record("answer", answered);
    expect(
      answered.execution.value.value,
      "effect from the shipped set, the others installed",
    ).toBe("4.1.6 7200000 21 true");
  }),
).pipe(Effect.provide(NodeServices.layer));

it.live(
  "on the released image with no registry that serves effect, an app with other dependencies installs only those, takes effect and the SQL packages from the image's shipped set, and runs",
  () => shippedShortcut,
  600_000,
);
