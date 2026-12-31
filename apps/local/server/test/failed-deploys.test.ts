import { expect } from "@effect/vitest";
import { checkoutCli, localHost, startFixedServer, tests } from "@executor-js/lab";
import { Effect, Redacted, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import declarations from "./failed-deploys.verifies.ts";

const appSource = (
  body: string,
) => `import { defineApp, object, query, router, string } from "apps";
${body}
const hello = query({ input: object({}), output: string() }, async () => "hello");
export default defineApp({}, { tools: router({ hello }) });
`;
const works = appSource("");

const reachingOut = (service: string) => `
const refused = (work) => work().then(() => "reached", () => "refused");
const tryAll = async () => {
  const seen = await Promise.all([
    refused(() => fetch("${service}/request")),
    refused(async () => {
      const { connect } = await import("cloudflare:sockets");
      const socket = connect("${new URL(service).host}");
      await socket.opened;
      const writer = socket.writable.getWriter();
      await writer.write(new TextEncoder().encode("GET /socket HTTP/1.1\\r\\nhost: service\\r\\n\\r\\n"));
      await socket.readable.getReader().read();
    }),
    refused(async () => {
      const { env } = await import("cloudflare:workers");
      if (Object.keys(env).length === 0) throw new Error("no bindings");
    }),
    refused(async () => caches.default.match("${service}/cache")),
  ]);
  throw new Error("The app saw: " + seen.join(", ") + ".");
};`;

const Called = Schema.Struct({
  structuredContent: Schema.Struct({
    execution: Schema.Struct({
      value: Schema.Tuple([
        Schema.Struct({ ok: Schema.Boolean, value: Schema.optional(Schema.Json) }),
      ]),
    }),
  }),
});
const Release = Schema.Struct({ version: Schema.String });
const Created = Schema.Struct({ id: Schema.String });
const Workspace = Schema.Struct({ revision: Schema.Struct({ commit: Schema.String }) });

const opened = Effect.gen(function* () {
  const host = yield* localHost;
  const client = yield* host.http();
  const mcp = yield* host.mcp;
  const get = (path: string) =>
    client.execute(HttpClientRequest.get(path)).pipe(
      Effect.flatMap((response) => response.json),
      Effect.scoped,
      Effect.orDie,
    );
  const { version } = yield* Effect.flatMap(
    get("/api/framework/release"),
    Schema.decodeUnknownEffect(Release),
  ).pipe(Effect.orDie);
  const callTool = (path: string, input: object) =>
    mcp.callTool("call", { calls: [{ path, input }] });
  const call = (tool: string, input: object) => callTool(`tools.executor.${tool}`, input);
  const files = (
    index: string,
    more: ReadonlyArray<{ readonly path: string; readonly content: string }> = [],
  ) => [
    { path: "index.ts", content: index },
    {
      path: "package.json",
      content: JSON.stringify({
        name: "notes",
        private: true,
        type: "module",
        dependencies: { apps: version },
      }),
    },
    ...more,
  ];
  const state = Effect.gen(function* () {
    const apps = yield* Schema.decodeUnknownEffect(Schema.Array(Created))(
      yield* get("/v1/apps"),
    ).pipe(Effect.orDie);
    const versions = yield* Effect.forEach(apps, ({ id }) => get(`/v1/apps/${id}/versions`));
    return { apps: yield* get("/v1/apps"), versions };
  });
  const succeeded = (answer: unknown) =>
    Schema.decodeUnknownEffect(Called)(answer).pipe(
      Effect.orDie,
      Effect.map(({ structuredContent }) => structuredContent.execution.value[0]),
      Effect.tap(({ ok }) => Effect.sync(() => expect(ok, JSON.stringify(answer)).toBe(true))),
    );
  return { host, client, call, callTool, files, get, state, succeeded };
});

const failed = (message: string, instructions: string) => ({
  structuredContent: {
    execution: {
      value: [
        {
          ok: false,
          error: {
            response: {
              message: expect.stringContaining(message),
              recovery: {
                action: expect.stringMatching(/^This deploy created and changed nothing\./u),
                instructions: expect.stringContaining(instructions),
              },
            },
          },
        },
      ],
    },
  },
});

tests(declarations, {
  "a-failed-build-changed-nothing": () =>
    Effect.gen(function* () {
      const { client, call, files, state, succeeded } = yield* opened;
      const created = yield* succeeded(
        yield* call("appManagement.create", { body: { name: "Unfinished", files: files(works) } }),
      );
      const { id: unfinished } = yield* Schema.decodeUnknownEffect(Created)(created.value).pipe(
        Effect.orDie,
      );
      yield* succeeded(
        yield* call("apps.deploy", {
          body: { owner: "local", name: "Running", files: files(works) },
        }),
      );
      const running = yield* succeeded(yield* call("appManagement.list", {}));
      const listed = yield* Schema.decodeUnknownEffect(
        Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
      )(running.value).pipe(Effect.orDie);
      const app = listed.find(({ name }) => name === "Running")?.id ?? "";
      const before = yield* state;

      const broken = [
        { files: files(appSource("const total: = 1;")), says: "index.ts" },
        { files: files(appSource('throw new Error("no rates");')), says: "no rates" },
      ];
      const targets = [
        { target: { name: "Notes" }, says: "made no app" },
        { target: { app: unfinished }, says: `App ${unfinished} exists and has no version yet` },
        { target: { app }, says: `did not replace the version app ${app} runs` },
      ];
      yield* Effect.forEach(broken, (source) =>
        Effect.forEach(targets, ({ target, says }) =>
          Effect.gen(function* () {
            const answer = yield* call("apps.deploy", {
              body: { owner: "local", ...target, files: source.files },
            });
            expect(answer).toMatchObject(failed(source.says, says));
            expect(JSON.stringify(answer)).not.toContain("may have changed data");
          }),
        ),
      );
      const [index, manifest] = files(works);
      yield* Effect.forEach(
        [
          { files: [manifest], says: "expected a root index.ts" },
          { files: [index, index, manifest], says: "expected unique paths" },
        ],
        (refused) =>
          Effect.forEach([app, unfinished], (target) =>
            Effect.gen(function* () {
              const answer = yield* call("appManagement.deploy", {
                path: { app: target },
                body: { files: refused.files },
              });
              expect(answer).toMatchObject(
                failed(refused.says, `Send the corrected deploy to app ${target} again`),
              );
              expect(JSON.stringify(answer)).not.toContain("may have changed data");
            }),
          ),
      );
      const direct = yield* client
        .execute(
          HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post("/v1/apps/deploy"), {
            owner: "local",
            name: "Notes",
            files: broken[0]?.files,
          }),
        )
        .pipe(Effect.flatMap((response) => response.json));
      expect(direct).toMatchObject({
        _tag: "VersionBuildFailed",
        recovery: { action: expect.stringContaining("This deploy created and changed nothing.") },
      });
      expect(yield* state).toEqual(before);

      yield* succeeded(
        yield* call("appManagement.deploy", {
          path: { app: unfinished },
          body: { files: files(works) },
        }),
      );
    }),
  "an-app-started-for-a-deploy-reaches-nothing": () =>
    Effect.gen(function* () {
      const { call, callTool, files, state, succeeded } = yield* opened;
      const service = yield* startFixedServer({ "/tool": "ok" });
      const calling = `import { defineApp, object, query, router, string } from "apps";
const hello = query({ input: object({}), output: string() }, async () =>
  String((await fetch("${service.url}/tool")).status));
export default defineApp({}, { tools: router({ hello }) });
`;
      yield* succeeded(
        yield* call("apps.deploy", {
          body: { owner: "local", name: "Calling", files: files(calling) },
        }),
      );
      const before = yield* state;
      const moments = {
        "as the app loads": "await tryAll();",
        "as its requirements are read": "Response.prototype.json = tryAll;",
      };
      yield* Effect.forEach(Object.entries(moments), ([moment, start]) =>
        Effect.gen(function* () {
          const source = appSource(`${reachingOut(service.url)}\n${start}`);
          const answer = yield* call("apps.deploy", {
            body: { owner: "local", name: "Notes", files: files(source) },
          });
          expect(answer, moment).toMatchObject(
            failed("The app saw: refused, refused, refused, refused.", "made no app"),
          );
        }),
      );
      expect(yield* service.requested).toEqual([]);
      expect(yield* state).toEqual(before);

      const reached = yield* succeeded(yield* callTool("tools.calling.hello", {}));
      expect(reached).toMatchObject({ value: "200" });
      expect(yield* service.requested).toEqual(["GET /tool"]);
    }).pipe(Effect.scoped),
  "the-command-line-says-what-was-saved": () =>
    Effect.gen(function* () {
      const { host, call, files, get, succeeded } = yield* opened;
      const created = yield* succeeded(
        yield* call("appManagement.create", {
          body: { name: "Notes", files: files(appSource("const total: = 1;")) },
        }),
      );
      const { id } = yield* Schema.decodeUnknownEffect(Created)(created.value).pipe(Effect.orDie);
      const cli = yield* checkoutCli({ host: host.baseUrl });
      const environment = { EXECUTOR_API_KEY: Redacted.value(host.administratorCredential) };
      const run = (args: ReadonlyArray<string>) =>
        cli.run(["apps", ...args, "--app", id], { environment });
      const read = yield* run(["source", "--out", "notes"]);
      expect(read.exitCode, read.stderr).toBe(0);
      const deployed = yield* run(["deploy", "--files", "notes"]);
      expect(deployed.exitCode).toBe(1);
      const said = deployed.rawStdout;
      const { revision } = yield* Schema.decodeUnknownEffect(Workspace)(
        yield* get(`/api/apps/${id}/workspace`),
      ).pipe(Effect.orDie);
      expect(said).toContain("index.ts");
      expect(said).toContain(`saved as commit ${revision.commit}, but no version was deployed`);
      expect(said).not.toContain("changed nothing");
    }),
  "a-failed-migration-may-have-changed": () =>
    Effect.gen(function* () {
      const { call, files } = yield* opened;
      const answer = yield* call("apps.deploy", {
        body: {
          owner: "local",
          name: "Notes",
          files: files(works, [
            {
              path: "migrations/0001_notes.sql",
              content: "CREATE TABLE notes (id INTEGER);\nCREATE TABLE notes (id INTEGER);\n",
            },
          ]),
        },
      });
      expect(answer).toMatchObject({
        structuredContent: {
          execution: {
            value: [
              {
                ok: false,
                error: {
                  response: {
                    message: expect.stringContaining("migration failed"),
                    recovery: {
                      action: expect.stringContaining("Do not automatically repeat"),
                      instructions: expect.stringContaining("may have changed data"),
                    },
                  },
                },
              },
            ],
          },
        },
      });
      expect(JSON.stringify(answer)).not.toContain("changed nothing");
    }),
});
