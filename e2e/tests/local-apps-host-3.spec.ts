import { holdUndeletable } from "../support/undeletable-files.ts";
import { expect, layer } from "@effect/vitest";
import { Clock, Effect, Fiber, FileSystem, Redacted, Schedule, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { connectMcpApps } from "../support/mcp-apps-client.ts";
import { Browser } from "../support/browser.ts";
import { Evidence } from "../support/evidence.ts";
import { rebuildProbe } from "../support/call-time-apps.ts";
import { builtInPageFiles } from "../support/built-in-page-app.ts";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { appsHostWorkerd } from "../support/apps-host-process.ts";
import { memberMcpUpstream } from "../support/member-mcp-upstream.ts";
import { memberToolsApp } from "../support/member-tools-app.ts";
import {
  Deployed,
  Searched,
  Described,
  Called,
  Executed,
  exampleFiles,
  linkMemberKey,
  appAddress,
  streamFrom,
  PendingApproval,
  approvalBoundSource,
  approving,
  RestartRows,
  publicPageApp,
} from "../support/local-apps-host-cases.ts";

layer(TestLive, { excludeTestServices: true })("Local app host", (it) => {
  it.effect(scenarios.localAppsHostStreamCutByDeploy.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const files = (version: string) => [
          manifest,
          {
            path: "index.ts",
            content: `import { Access } from "apps";
import { Effect, Schedule, Stream } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/stream"] });
// ${version}
export const app = HttpRouter.add(
  "GET",
  "/stream",
  Effect.succeed(
    HttpServerResponse.stream(
      Stream.range(1, 120).pipe(
        Stream.schedule(Schedule.spaced("100 millis")),
        Stream.map((line) => new TextEncoder().encode("line " + line + "\\n")),
      ),
      { contentType: "text/plain" },
    ),
  ),
);
`,
          },
        ];
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name: "Streams", files: files("first") },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const reading = yield* Effect.forkChild(
          streamFrom(target.metadata.origin, app.id, "/stream"),
        );
        yield* Effect.sleep("2 seconds");
        const redeployed = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", app: app.id, files: files("second") },
          headers,
        );
        expect(redeployed.status, JSON.stringify(redeployed.body)).toBe(200);
        const read = yield* Fiber.join(reading);
        const rows = yield* Effect.flatMap(
          session.send("GET", `/api/apps/${app.id}/records/calls?kind=request`, undefined, headers),
          (response) => Effect.succeed(response.body),
        );
        yield* evidence.json("stream-cut.json", { read, rows });
        expect(read.lines).toBeLessThan(120);
        expect(read.ended, "a stream cut by a redeploy ends as an abort").toBe("aborted");
      }),
    ),
  );

  it.effect(scenarios.localAppsHostDeployDrain.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const files = (version: string) => [
          manifest,
          {
            path: "index.ts",
            content: `import { Access } from "apps";
import { Effect, Layer, Schedule, Stream } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/short", "/long"] });
// ${version}
const lines = (count: number) =>
  Effect.succeed(
    HttpServerResponse.stream(
      Stream.range(1, count).pipe(
        Stream.schedule(Schedule.spaced("100 millis")),
        Stream.map((line) => new TextEncoder().encode("line " + line + "\\n")),
      ),
      { contentType: "text/plain" },
    ),
  );
export const app = Layer.mergeAll(
  HttpRouter.add("GET", "/short", lines(30)),
  HttpRouter.add("GET", "/long", lines(300)),
);
`,
          },
        ];
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name: "Drained streams", files: files("first") },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const timed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
          Effect.map(effect, (value) => ({ value, endedAt: Date.now() }));
        const short = yield* Effect.forkChild(
          timed(streamFrom(target.metadata.origin, app.id, "/short")),
        );
        const long = yield* Effect.forkChild(
          timed(streamFrom(target.metadata.origin, app.id, "/long")),
        );
        yield* Effect.sleep("500 millis");
        const deployStartedAt = Date.now();
        const redeployed = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", app: app.id, files: files("second") },
          headers,
        );
        const deployMs = Date.now() - deployStartedAt;
        expect(redeployed.status, JSON.stringify(redeployed.body)).toBe(200);
        const shortRead = yield* Fiber.join(short);
        const longRead = yield* Fiber.join(long);
        const longCutMs = longRead.endedAt - deployStartedAt;
        yield* evidence.json("deploy-drain.json", {
          deployMs,
          short: shortRead.value,
          long: longRead.value,
          longCutMs,
        });
        expect(shortRead.value, "a stream that ends within the drain arrives whole").toEqual({
          ended: "normally",
          lines: 30,
        });
        expect(longRead.value.ended, "a stream still open after the drain is cut as an abort").toBe(
          "aborted",
        );
        expect(longRead.value.lines).toBeLessThan(300);
        expect(longCutMs, "the open stream is cut only after the 5 s drain").toBeGreaterThanOrEqual(
          4_500,
        );
        expect(
          deployMs,
          "the deploy waits for the drain and no longer than it needs",
        ).toBeGreaterThanOrEqual(4_500);
      }),
    ),
  );

  it.effect(scenarios.localAppsHostRichResults.title, (context) =>
    withCase(
      context,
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
        const pixel =
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Rich results",
            files: [
              manifest,
              {
                path: "index.ts",
                content: `import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
const Picture = Tool.make("picture", { description: "A picture and a link", success: Schema.String }).annotate(Tool.Readonly, true);
const Tools = Toolkit.make(Picture);
export const app = McpServer.layerHttpRequestScoped({
  name: "rich",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
  registrations: McpServer.toolkit(Tools, {
    content: {
      picture: (caption) => [
        { type: "text", text: caption },
        { type: "image", data: Uint8Array.from(atob(${JSON.stringify(pixel)}), (char) => char.charCodeAt(0)), mimeType: "image/png" },
        { type: "resource_link", uri: "https://example.com/report.pdf", name: "report.pdf", mimeType: "application/pdf" },
      ],
    },
  }).pipe(Layer.provide(Tools.toLayer({ picture: () => Effect.succeed("a red dot") }))),
});
`,
              },
            ],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-rich");
        const result = yield* approving(
          client,
          "Call a tool that returns a picture and a link",
          "call",
          {
            calls: { path: `tools[${JSON.stringify(app.slug)}].picture`, input: {} },
          },
        );
        yield* evidence.json("rich-result.json", {
          structured: result.structuredContent,
          content: result.content,
        });
        const called = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            execution: Schema.Struct({
              value: Schema.Struct({
                value: Schema.Struct({
                  value: Schema.String,
                  content: Schema.Tuple([
                    Schema.Struct({
                      type: Schema.Literal("image"),
                      mimeType: Schema.Literal("image/png"),
                      contentIndex: Schema.Number,
                    }),
                    Schema.Struct({
                      type: Schema.Literal("resource_link"),
                      uri: Schema.Literal("https://example.com/report.pdf"),
                      name: Schema.Literal("report.pdf"),
                    }),
                  ]),
                }),
              }),
            }),
          }),
        )(result.structuredContent);
        expect(called.execution.value.value.value).toBe("a red dot");
        const image = (
          result.content as ReadonlyArray<{ readonly type: string; readonly data?: string }>
        )[called.execution.value.value.content[0].contentIndex];
        expect(image?.type).toBe("image");
        expect(image?.data).toBe(pixel);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(
    scenarios.localAppsHostCallCutByDeploy.title,
    (context) =>
      withCase(
        context,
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
          const files = (answer: string) => [
            manifest,
            {
              path: "index.ts",
              content: `import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
const Long = Tool.make("long", { description: "Answers after 20 s", success: Schema.String }).annotate(Tool.Readonly, true);
const Tools = Toolkit.make(Long);
export const app = McpServer.layerHttpRequestScoped({
  name: "long",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
  registrations: McpServer.toolkit(Tools).pipe(
    Layer.provide(Tools.toLayer({ long: () => Effect.as(Effect.sleep("20 seconds"), "${answer}") })),
  ),
});
`,
            },
          ];
          const created = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            { owner: "local", name: "Cut by deploy", files: files("first") },
            headers,
          );
          expect(created.status, JSON.stringify(created.body)).toBe(200);
          const { app } = yield* body(Deployed, created);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          const client = yield* mcp.connect(target.apiKey, "local-apps-host-cut-by-deploy");
          const running = yield* Effect.forkChild(
            approving(client, "Call a tool that outlasts a redeploy's drain", "call", {
              calls: { path: `tools[${JSON.stringify(app.slug)}].long`, input: {} },
            }),
          );
          yield* Effect.sleep("1500 millis");
          const redeployed = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            { owner: "local", app: app.id, files: files("second") },
            headers,
          );
          expect(redeployed.status, JSON.stringify(redeployed.body)).toBe(200);
          const result = yield* Fiber.join(running);
          yield* evidence.json("cut-by-deploy.json", result.structuredContent);
          const failed = yield* Schema.decodeUnknownEffect(
            Schema.Struct({
              execution: Schema.Struct({
                value: Schema.Struct({
                  ok: Schema.Literal(false),
                  error: Schema.Struct({
                    response: Schema.Struct({ code: Schema.String, message: Schema.String }),
                  }),
                }),
              }),
            }),
          )(result.structuredContent);
          expect(failed.execution.value.error.response.message).toContain(
            "The app is being deployed again while this call ran, so the call was cut off before the app answered.",
          );
          const rows = yield* Effect.flatMap(
            session.send("GET", `/api/apps/${app.id}/records/calls?kind=tool`, undefined, headers),
            (response) =>
              body(
                Schema.Struct({
                  calls: Schema.Array(
                    Schema.Struct({
                      outcome: Schema.String,
                      error: Schema.NullOr(Schema.Struct({ tag: Schema.NullOr(Schema.String) })),
                    }),
                  ),
                }),
                response,
              ),
          );
          yield* evidence.json("cut-by-deploy-rows.json", rows);
          expect(rows.calls[0], "the call's row is cut_off, by the stop's tag").toMatchObject({
            outcome: "cut_off",
            error: { tag: "AppStopped" },
          });
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 180_000 },
  );

  it.effect(scenarios.localAppsHostCallFirstResponseStatus.title, (context) =>
    withCase(
      context,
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
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Slow tool",
            files: [
              manifest,
              {
                path: "index.ts",
                content: `import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
const Slow = Tool.make("slow", { description: "Answers after 5 s", success: Schema.String }).annotate(Tool.Readonly, true);
const Tools = Toolkit.make(Slow);
export const app = McpServer.layerHttpRequestScoped({
  name: "slow",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
  registrations: McpServer.toolkit(Tools).pipe(
    Layer.provide(Tools.toLayer({ slow: () => Effect.as(Effect.sleep("5 seconds"), "late") })),
  ),
});
`,
              },
            ],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-slow-call");
        const result = yield* approving(client, "Call a tool slower than the limit", "call", {
          calls: { path: `tools[${JSON.stringify(app.slug)}].slow`, input: {} },
        });
        yield* evidence.json("slow-call.json", result.structuredContent);
        const failed = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            execution: Schema.Struct({
              value: Schema.Struct({
                ok: Schema.Literal(false),
                error: Schema.Struct({
                  response: Schema.Struct({
                    code: Schema.String,
                    status: Schema.Number,
                    message: Schema.String,
                  }),
                }),
              }),
            }),
          }),
        )(result.structuredContent);
        const rows = yield* Effect.flatMap(
          session.send("GET", `/api/apps/${app.id}/records/calls?kind=tool`, undefined, headers),
          (response) =>
            body(
              Schema.Struct({
                calls: Schema.Array(
                  Schema.Struct({
                    statusCode: Schema.NullOr(Schema.Number),
                    error: Schema.NullOr(Schema.Struct({ tag: Schema.NullOr(Schema.String) })),
                  }),
                ),
              }),
              response,
            ),
        );
        yield* evidence.json("slow-call-rows.json", rows);
        expect(failed.execution.value.error.response.message).toContain(
          "did not start answering within 2 s",
        );
        expect(rows.calls[0], "the call's row is the first-response stop's").toMatchObject({
          statusCode: 504,
          error: { tag: "FirstResponseTimeout" },
        });
        expect(
          failed.execution.value.error.response.status,
          "the agent is answered with the stop's own status, the one its row records",
        ).toBe(504);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostFirstResponseLimit.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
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
            name: "Slow to answer",
            files: [
              manifest,
              {
                path: "index.ts",
                content: `import { Access } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/slow"] });
export const app = HttpRouter.add(
  "GET",
  "/slow",
  Effect.sleep("5 seconds").pipe(Effect.as(HttpServerResponse.text("finally"))),
);
`,
              },
            ],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const answer = yield* appAddress(target.metadata.origin, app.id, "/slow");
        const text = answer.chunks.map((chunk) => chunk.text).join("");
        yield* evidence.json("first-response.json", { status: answer.status, text });
        expect(answer.status).toBe(504);
        expect(text).toContain("did not start answering within 2 s");
        expect(text).toContain("can declare a longer limit");
        const rows = yield* Effect.flatMap(
          session.send("GET", `/api/apps/${app.id}/records/calls?kind=request`, undefined, headers),
          (response) =>
            body(
              Schema.Struct({
                calls: Schema.Array(
                  Schema.Struct({
                    statusCode: Schema.NullOr(Schema.Number),
                    error: Schema.NullOr(Schema.Struct({ tag: Schema.NullOr(Schema.String) })),
                  }),
                ),
              }),
              response,
            ),
        );
        expect(rows.calls[0]).toMatchObject({
          statusCode: 504,
          error: { tag: "FirstResponseTimeout" },
        });
      }),
    ),
  );

  it.effect(scenarios.localAppsHostFirstResponseDeclared.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const slowApp = (name: string, declared: string, waits: string) =>
          Effect.gen(function* () {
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
                    content: `import { Access, Http } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/slow"] });
export const http = Http.declare({ firstResponse: ${JSON.stringify(declared)} });
export const app = HttpRouter.add(
  "GET",
  "/slow",
  Effect.sleep(${JSON.stringify(waits)}).pipe(Effect.as(HttpServerResponse.text("finally"))),
);
`,
                  },
                ],
              },
              headers,
            );
            expect(created.status, JSON.stringify(created.body)).toBe(200);
            const { app } = yield* body(Deployed, created);
            yield* Effect.addFinalizer(() =>
              session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
            );
            const answer = yield* appAddress(target.metadata.origin, app.id, "/slow");
            return {
              status: answer.status,
              text: answer.chunks.map((chunk) => chunk.text).join(""),
            };
          });
        const longer = yield* slowApp("Declares longer", "8 seconds", "5 seconds");
        const pastCeiling = yield* slowApp("Declares past the ceiling", "10 minutes", "8 seconds");
        yield* evidence.json("first-response-declared.json", { longer, pastCeiling });
        expect(longer, "the declared 8 s beats the host's 2 s default").toEqual({
          status: 200,
          text: "finally",
        });
        expect(pastCeiling.status).toBe(504);
        expect(pastCeiling.text).toContain("did not start answering within 6 s");
        expect(pastCeiling.text).toContain("the limit it declares");
        expect(pastCeiling.text).toContain("This host allows up to 6 s");
      }),
    ),
  );

  it.effect(scenarios.localAppsHostAccountHooksAtDeploy.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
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
            name: "Account hooks",
            files: [
              manifest,
              {
                path: "index.ts",
                content: `import { Accounts, Provider } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
const Key = Provider.apiKey({ name: "Hooks key", label: "API key" });
export const accounts = Accounts.declare({ user: { key: Key } });
export const hooks = Accounts.hooks(accounts, { onLink: () => Effect.void });
export const app = HttpRouter.add("GET", "/*", Effect.succeed(HttpServerResponse.text("hooks")));
`,
              },
            ],
          },
          headers,
        );
        yield* evidence.json("account-hooks-deploy.json", created.body);
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        expect(created.body).toMatchObject({ accountHooks: { onLink: 1, onUnlink: 0 } });
      }),
    ),
  );

  it.effect(scenarios.localAppsPublicPageOnlyItsOwn.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const evidence = yield* Evidence;
        const { deployed, anonymous } = yield* publicPageApp("Public page and private files", [
          "/",
          "/logo.png",
        ]);
        const page = yield* anonymous("/");
        const script = yield* anonymous("/assets/app.js");
        const logo = yield* anonymous("/logo.png");
        const route = yield* anonymous("/assets/members.json");
        const file = yield* anonymous("/members.txt");
        const document = yield* anonymous("/members.HTML");
        yield* evidence.json("anonymous.json", {
          warnings: deployed.warnings,
          page,
          script,
          logo,
          route,
          file,
          document,
        });
        expect(page.status, "the public page answers anyone").toBe(200);
        expect(script.text, "the public page's own script under assets/ answers anyone").toContain(
          "public",
        );
        expect(logo.text, "a root file the app declared public answers anyone").toContain(
          "public logo",
        );
        expect(
          deployed.warnings?.filter((warning) => warning.code === "PageFilesNotPublic") ?? [],
          "with every file the page refers to public, the deploy warns of none",
        ).toEqual([]);
        expect(route.text, "a private route under /assets/ is not run anonymously").not.toContain(
          "members only",
        );
        expect(
          file.text,
          "a root file the app did not declare public is not served anonymously",
        ).not.toContain("members only");
        expect(
          document.text,
          "an HTML document not declared public is not served anonymously, whatever the case of its extension",
        ).not.toContain("members only");
      }),
    ),
  );

  it.effect(scenarios.localAppsPublicPageUndeclaredFile.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const evidence = yield* Evidence;
        const { deployed, anonymous } = yield* publicPageApp(
          "Public page with an undeclared logo",
          ["/"],
        );
        const page = yield* anonymous("/");
        const logo = yield* anonymous("/logo.png");
        yield* evidence.json("anonymous.json", { warnings: deployed.warnings, page, logo });
        expect(page.status, "the public page answers anyone").toBe(200);
        expect(logo.text, "a root file the app did not declare is refused to anyone").not.toContain(
          "public logo",
        );
        expect(
          deployed.warnings?.filter((warning) => warning.code === "PageFilesNotPublic"),
          "the deploy names the file the public page refers to and the line that shares it",
        ).toEqual([
          {
            code: "PageFilesNotPublic",
            message:
              'A public page refers to files an anonymous visitor is refused: logo.png (from index.html). With a public page, files under assets/ are public; any other file is public only when its path is declared. To share them, add "/logo.png" to the app\'s Access.declare({ public: [...] }).',
          },
        ]);
      }),
    ),
  );

  it.effect(scenarios.localAppsAddressFailureWords.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence,
          processes = yield* ChildProcessSpawner.ChildProcessSpawner;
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
            name: "Slow public route",
            files: [
              manifest,
              {
                path: "index.ts",
                content: `import { Access } from "apps";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/slow", "/quick"] });
export const app = Layer.mergeAll(
  HttpRouter.add("GET", "/slow", Effect.sleep("20 seconds").pipe(Effect.as(HttpServerResponse.text("slow answer")))),
  HttpRouter.add("GET", "/quick", Effect.succeed(HttpServerResponse.text("quick answer"))),
);
`,
              },
            ],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.ignore),
        );
        const warm = yield* appAddress(target.metadata.origin, app.id, "/quick");
        expect(
          warm.chunks.map((chunk) => chunk.text).join(""),
          "the app answers anyone on its public path before its host is stopped",
        ).toBe("quick answer");
        const host = yield* appsHostWorkerd(target.directory);
        const waiting = yield* Effect.forkChild(
          appAddress(target.metadata.origin, app.id, "/slow"),
        );
        yield* Effect.sleep("2 seconds");
        yield* processes.string(ChildProcess.make("kill", ["-KILL", String(host)]));
        const reply = yield* Fiber.join(waiting);
        const text = reply.chunks.map((chunk) => chunk.text).join("");
        yield* evidence.json("address-failure.json", { status: reply.status, text });
        expect(reply.status, text).toBe(502);
        expect(
          JSON.parse(text),
          "an anonymous caller is told the app did not answer, in fixed words, with a stable reason",
        ).toEqual({
          _tag: "AppUnreachable",
          reason: "AppDidNotAnswer",
          message:
            "This request could not reach the app: the app did not answer. Try again shortly.",
        });
        for (const internal of [" at ", "bld_", "dpl_", "Error:", "socket", "closed"])
          expect(text, `the answer carries no internal detail (${internal})`).not.toContain(
            internal,
          );
      }),
    ),
  );

  it.effect(scenarios.localAppsPageRevalidation.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const original = "export const page = 'revalidated';\n".repeat(40);
        const deployPage = (
          script: string,
          existing?: string,
          chunk = "export const hashed = true;\n",
        ) =>
          Effect.gen(function* () {
            const created = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              {
                owner: "local",
                ...(existing === undefined ? { name: "Page revalidation" } : { app: existing }),
                files: [
                  manifest,
                  {
                    path: "index.ts",
                    content: `import { Access } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/"] });
export const app = HttpRouter.add("GET", "/api/ping", Effect.succeed(HttpServerResponse.text("pong")));
`,
                  },
                  {
                    path: "ui/dist/index.html",
                    content:
                      '<!doctype html><title>Revalidated</title><script type="module" src="/assets/app.js"></script>\n',
                  },
                  { path: "ui/dist/assets/app.js", content: script },
                  {
                    path: "ui/dist/assets/chunk-ABCDEFGH12.js",
                    content: chunk,
                  },
                ],
              },
              headers,
            );
            expect(created.status, JSON.stringify(created.body)).toBe(200);
            return (yield* body(Deployed, created)).app;
          });
        const app = yield* deployPage(original);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.ignore),
        );
        const fetchedAt = (path: string, extra: Record<string, string>) =>
          appAddress(target.metadata.origin, app.id, path, extra).pipe(
            Effect.map((reply) => ({
              status: reply.status,
              etag: reply.headers["etag"],
              cacheControl: reply.headers["cache-control"],
              range: reply.headers["content-range"],
              acceptRanges: reply.headers["accept-ranges"],
              text: reply.chunks.map((chunk) => chunk.text).join(""),
            })),
          );
        const fetched = (extra: Record<string, string>) => fetchedAt("/assets/app.js", extra);
        const whole = yield* fetched({});
        const hashed = yield* fetchedAt("/assets/chunk-ABCDEFGH12.js", {});
        const tag = String(whole.etag);
        const unchanged = yield* fetched({ "if-none-match": tag });
        const first = yield* fetched({ range: "bytes=0-5" });
        const last = yield* fetched({ range: "bytes=-3" });
        const beyond = yield* fetched({ range: `bytes=${original.length + 10}-` });
        const stale = yield* fetched({ range: "bytes=0-5", "if-range": '"another"' });
        yield* deployPage(`${original}export const second = true;\n`, app.id);
        const redeployed = yield* fetched({ "if-none-match": tag });
        yield* evidence.json("revalidation.json", {
          whole: { ...whole, text: undefined },
          unchanged,
          first,
          last,
          beyond,
          stale: { ...stale, text: stale.text.length },
          redeployed: { ...redeployed, text: redeployed.text.length },
        });
        expect(whole.status).toBe(200);
        expect(whole.etag, "a page file carries an ETag").toMatch(/^"[A-Za-z0-9_-]+"$/u);
        expect(whole.acceptRanges, "a page file says it serves byte ranges").toBe("bytes");
        expect(
          { status: unchanged.status, text: unchanged.text },
          "a revalidation with the current ETag is answered 304, with no body",
        ).toEqual({ status: 304, text: "" });
        expect(first, "a range is answered 206 with just those bytes").toMatchObject({
          status: 206,
          range: `bytes 0-5/${original.length}`,
          text: original.slice(0, 6),
        });
        expect(last, "a suffix range is answered with the last bytes").toMatchObject({
          status: 206,
          range: `bytes ${original.length - 3}-${original.length - 1}/${original.length}`,
          text: original.slice(-3),
        });
        expect(beyond, "a range past the end is answered 416").toMatchObject({
          status: 416,
          range: `bytes */${original.length}`,
        });
        expect(
          { status: stale.status, length: stale.text.length },
          "a range whose If-Range is stale gets the whole file",
        ).toEqual({ status: 200, length: original.length });
        expect(redeployed.status, "after a redeploy the old ETag no longer matches").toBe(200);
        expect(redeployed.etag).not.toBe(whole.etag);
        yield* deployPage(`${original}export const second = true;\n`, app.id);
        const sameBytes = yield* fetched({ "if-none-match": String(redeployed.etag) });
        expect(
          sameBytes.status,
          "a redeploy that leaves the file's bytes as they were keeps its ETag, so a revalidation is answered 304",
        ).toBe(304);
        yield* deployPage(
          `${original}export const second = true;\n`,
          app.id,
          "export const hashed = 'changed under the same name';\n",
        );
        const changedChunk = yield* fetchedAt("/assets/chunk-ABCDEFGH12.js", {
          "if-none-match": String(hashed.etag),
        });
        yield* evidence.json("hash-looking-name.json", {
          first: { ...hashed, text: undefined },
          changed: changedChunk,
        });
        expect(
          {
            unhashed: whole.cacheControl,
            hashLooking: hashed.cacheControl,
            changedHashLooking: changedChunk.cacheControl,
          },
          "a file the deployer named is revalidated, never cached for a year, even when its name looks content-hashed",
        ).toEqual({
          unhashed: "no-cache",
          hashLooking: "no-cache",
          changedHashLooking: "no-cache",
        });
        expect(
          { status: changedChunk.status, text: changedChunk.text },
          "new bytes under a hash-looking name are served to a browser revalidating the old ones",
        ).toEqual({ status: 200, text: "export const hashed = 'changed under the same name';\n" });
      }),
    ),
  );

  it.effect(scenarios.localAppsPageLeaveWhileWriting.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence,
          browser = yield* Browser;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Page with a slow write",
            files: [
              manifest,
              {
                path: "index.ts",
                content: `import { Access } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/", "/api/slow"] });
export const app = HttpRouter.add("POST", "/api/slow", Effect.sleep("4 seconds").pipe(Effect.as(HttpServerResponse.text("saved"))));
`,
              },
              {
                path: "ui/index.html",
                content:
                  '<!doctype html><title>ready</title><button id="save">Save</button><script type="module" src="/main.ts"></script>\n',
              },
              {
                path: "ui/main.ts",
                content: `import { pageHttpClient } from "apps/page";
import { Effect } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
document.getElementById("save")?.addEventListener("click", () => {
  document.title = "saving";
  Effect.runFork(
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      yield* client.execute(HttpClientRequest.post("/api/slow"));
      document.title = "saved";
    }).pipe(Effect.provide(pageHttpClient)),
  );
});
`,
              },
            ],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.ignore),
        );
        const appOrigin = `http://${app.id.replace(/^app_/u, "app-")}.localhost:${new URL(target.metadata.origin).port}`;
        yield* browser.use("Open the page", (page) => page.goto(new URL("/", appOrigin).href));
        yield* browser.use("Start the slow write", (page) =>
          page.click("#save").then(() => page.waitForFunction(() => document.title === "saving")),
        );
        const whileWriting = yield* browser.use("Leave while the write is in flight", (page) => {
          const asked = page
            .waitForEvent("dialog", { timeout: 5_000 })
            .then((dialog) => dialog.dismiss().then(() => dialog.type()));
          return page
            .reload({ timeout: 2_000 })
            .catch(() => undefined)
            .then(() => asked);
        });
        yield* browser.use("The write finishes", (page) =>
          page.waitForFunction(() => document.title === "saved", undefined, { timeout: 10_000 }),
        );
        const afterWriting = yield* browser.use("Leave once the write is done", (page) => {
          const asked = { by: "nobody" };
          page.once("dialog", (dialog) => {
            asked.by = dialog.type();
            dialog.dismiss().catch(() => undefined);
          });
          return page.reload({ timeout: 10_000 }).then(() => asked.by);
        });
        yield* evidence.json("leave-while-writing.json", { whileWriting, afterWriting });
        expect(whileWriting, "leaving while a write is in flight asks the person first").toBe(
          "beforeunload",
        );
        expect(afterWriting, "leaving once the write is done asks nothing").toBe("nobody");
      }),
    ),
  );

  it.effect(scenarios.localAppsPageFilesCollide.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const refused = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Page files collide",
            files: [
              ...builtInPageFiles(manifest),
              { path: "ui/public/index.html", content: "<!doctype html><p>a copy</p>\n" },
            ],
          },
          headers,
        );
        yield* evidence.json("page-files-collide.json", refused.body);
        expect(refused.status, "a page with two files at one path is refused").not.toBe(200);
        expect(JSON.stringify(refused.body), "the refusal names the path").toContain(
          "two files at index.html",
        );
      }),
    ),
  );

  it.effect(scenarios.localAppsPageLeaveTwoClients.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence,
          browser = yield* Browser;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Page with two clients",
            files: [
              manifest,
              {
                path: "index.ts",
                content: `import { Access } from "apps";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/", "/api/quick", "/api/slow"] });
export const app = Layer.mergeAll(
  HttpRouter.add("POST", "/api/quick", Effect.sleep("500 millis").pipe(Effect.as(HttpServerResponse.text("quick")))),
  HttpRouter.add("POST", "/api/slow", Effect.sleep("8 seconds").pipe(Effect.as(HttpServerResponse.text("slow")))),
);
`,
              },
              {
                path: "ui/index.html",
                content:
                  '<!doctype html><title>ready</title><button id="save">Save</button><script type="module" src="/main.ts"></script>\n',
              },
              {
                path: "ui/main.ts",
                content: `import { pageHttpClient } from "apps/page";
import { Effect } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
const write = (path: string, done: string) =>
  Effect.runFork(
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      yield* client.execute(HttpClientRequest.post(path));
      document.title = done;
    }).pipe(Effect.provide(pageHttpClient)),
  );
document.getElementById("save")?.addEventListener("click", () => {
  document.title = "saving";
  write("/api/slow", "slow done");
  write("/api/quick", "quick done");
});
`,
              },
            ],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.ignore),
        );
        const appOrigin = `http://${app.id.replace(/^app_/u, "app-")}.localhost:${new URL(target.metadata.origin).port}`;
        yield* browser.use("Open the page", (page) => page.goto(new URL("/", appOrigin).href));
        yield* browser.use("Start both writes; the quick one finishes", (page) =>
          page.click("#save").then(() =>
            page.waitForFunction(() => document.title === "quick done", undefined, {
              timeout: 5_000,
            }),
          ),
        );
        const whileTheSlowOneWrites = yield* browser.use(
          "Leave while the other client's write is in flight",
          (page) => {
            const asked = page
              .waitForEvent("dialog", { timeout: 4_000 })
              .then((dialog) => dialog.dismiss().then(() => dialog.type()))
              .catch(() => "nobody");
            return page
              .reload({ timeout: 2_000 })
              .catch(() => undefined)
              .then(() => asked);
          },
        );
        yield* evidence.json("leave-two-clients.json", { whileTheSlowOneWrites });
        expect(
          whileTheSlowOneWrites,
          "leaving while one client's write is in flight asks the person first, though the other client's write has finished",
        ).toBe("beforeunload");
      }),
    ),
  );

  it.effect(scenarios.localAppsPageEncodedName.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Page encoded names",
            files: [
              manifest,
              {
                path: "index.ts",
                content: `import { Access } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/", "/my file.txt"] });
export const app = HttpRouter.add("GET", "/api/ping", Effect.succeed(HttpServerResponse.text("pong")));
`,
              },
              { path: "ui/dist/index.html", content: "<!doctype html><title>Names</title>\n" },
              { path: "ui/dist/my file.txt", content: "declared by its own name\n" },
              { path: "ui/dist/other file.txt", content: "never declared\n" },
            ],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.ignore),
        );
        const anonymous = (path: string) =>
          appAddress(target.metadata.origin, app.id, path).pipe(
            Effect.map((reply) => ({
              status: reply.status,
              text: reply.chunks.map((chunk) => chunk.text).join(""),
            })),
          );
        const declared = yield* anonymous("/my%20file.txt");
        const undeclared = yield* anonymous("/other%20file.txt");
        yield* evidence.json("page-encoded-names.json", { declared, undeclared });
        expect(
          declared,
          "a file declared public by its own name is served when the browser sends its encoded spelling",
        ).toEqual({ status: 200, text: "declared by its own name\n" });
        expect(undeclared.status, "an undeclared file stays private").toBe(401);
      }),
    ),
  );

  it.effect(scenarios.localAppsHostDeployFacts.title, (context) =>
    withCase(
      context,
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
        const files = [
          manifest,
          { path: "ui/index.html", content: "<!doctype html><p>Facts</p>" },
          { path: "ui/vite.config.ts", content: "export default {};\n" },
          {
            path: "index.ts",
            content: `import { Access, Accounts, Provider, Settings } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
const Key = Provider.apiKey({ name: "Facts key", label: "API key" });
export const access = Access.declare({ public: ["/api/ping", "/hooks/*"] });
export const settings = Settings.declare({
  REGION: Settings.text("Region", { default: "eu" }),
  LABEL: Settings.text("Label"),
  API_SECRET: Settings.secret("API secret"),
  SIGNING_KEY: Settings.generated(),
});
export const accounts = Accounts.declare({ user: { key: Key } });
export const hooks = Accounts.hooks(accounts, { onLink: () => Effect.void });
export const app = HttpRouter.add("GET", "/api/ping", Effect.succeed(HttpServerResponse.text("pong")));
`,
          },
        ];
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name: "Deploy facts", files },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const saved = `secret-${crypto.randomUUID()}`;
        for (const [name, value] of [
          ["LABEL", "facts"],
          ["API_SECRET", saved],
        ] as const) {
          const written = yield* session.send(
            "PUT",
            `/dashboard/api/apps-host/apps/${app.id}/settings/${name}`,
            { value },
            headers,
          );
          expect(written.status, JSON.stringify(written.body)).toBe(200);
        }
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-deploy-facts");
        const redeployed = yield* approving(client, "Redeploy through appManagement", "call", {
          calls: {
            path: "tools.executor.appManagement.deploy",
            input: { path: { app: app.id }, body: { files } },
          },
        });
        const managed = yield* Schema.decodeUnknownEffect(Called)(redeployed.structuredContent);
        yield* evidence.json("deploy-facts.json", {
          appsDeploy: created.body,
          appManagementDeploy: managed.execution.value.value,
        });
        const facts = {
          warnings: [expect.objectContaining({ code: "PageNotBuilt" })],
          accountHooks: { onLink: 1, onUnlink: 0 },
          publicPaths: ["/api/ping", "/hooks/*"],
        };
        expect(created.body, "apps.deploy names its settings").toMatchObject({
          settings: [
            { name: "REGION", secret: false, set: true },
            { name: "LABEL", secret: false, set: false },
            { name: "API_SECRET", secret: true, set: false },
            { name: "SIGNING_KEY", secret: true, set: true },
          ],
        });
        expect(
          managed.execution.value.value,
          "appManagement.deploy names its settings",
        ).toMatchObject({
          settings: [
            { name: "REGION", secret: false, set: true },
            { name: "LABEL", secret: false, set: true },
            { name: "API_SECRET", secret: true, set: true },
            { name: "SIGNING_KEY", secret: true, set: true },
          ],
        });
        expect(JSON.stringify(managed.execution.value.value)).not.toContain(saved);
        expect(created.body, "apps.deploy").toMatchObject({
          ...facts,
          accountChanges: { required: ["key (user)"], noLongerRequired: [] },
        });
        expect(managed.execution.value.value, "appManagement.deploy").toMatchObject({
          ...facts,
          accountChanges: { required: [], noLongerRequired: [] },
        });
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostMemberListOwn.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const upstream = yield* memberMcpUpstream({ manyTools: 40 });
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name: "Member tools", files: [manifest, memberToolsApp(upstream.url)] },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const connection = yield* body(
          Schema.Struct({ id: Schema.String }),
          yield* session.send(
            "POST",
            "/v1/account-connections",
            { owner: "local", target: { app: app.id, requirement: "work", scope: "user" } },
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
            label: "Work",
            fields: { api_key: upstream.few.token },
          },
          headers,
        );
        expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-member-lists");
        const tool = <A>(label: string, name: string, args: unknown, schema: Schema.Codec<A>) =>
          Effect.gen(function* () {
            const result = yield* approving(client, label, name, args);
            yield* evidence.json(
              `${label.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-")}.json`,
              result.structuredContent,
            );
            return yield* Schema.decodeUnknownEffect(schema)(result.structuredContent);
          });
        const few = yield* upstream.toolNames(upstream.few);
        const path = (name: string) => `tools[${JSON.stringify(app.slug)}].${name}`;
        const found = yield* tool(
          "Search the member's tools",
          "search",
          { namespace: app.slug, query: "", limit: 100 },
          Searched,
        );
        expect(found.items.map((item) => item.path).toSorted()).toEqual(
          ["ping", ...few.map((name) => `work.${name}`)].map(path).toSorted(),
        );
        const first = few[0] ?? "";
        const described = yield* tool(
          "Describe the member's tool",
          "describe",
          { paths: [path(`work.${first}`)] },
          Described,
        );
        expect(described.items.map((item) => item.path)).toEqual([path(`work.${first}`)]);
        const called = yield* tool(
          "Call the member's tool",
          "call",
          { calls: { path: path(`work.${first}`), input: {} } },
          Called,
        );
        const received = yield* upstream.received;
        yield* evidence.json("member-list.json", { few, called: called.execution.value, received });
        expect(
          received.some(
            (row) =>
              row.member === upstream.few.label &&
              row.method === "tools/call" &&
              row.tool === first,
          ),
          "the call reached the upstream as the member whose account it is",
        ).toBe(true);
        expect(received.some((row) => row.member === upstream.many.label)).toBe(false);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostMemberListFollowsLinks.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const upstream = yield* memberMcpUpstream({ manyTools: 40 });
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name: "Member links", files: [manifest, memberToolsApp(upstream.url)] },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const link = (token: string, label: string) =>
          Effect.gen(function* () {
            const connection = yield* body(
              Schema.Struct({ id: Schema.String }),
              yield* session.send(
                "POST",
                "/v1/account-connections",
                { owner: "local", target: { app: app.id, requirement: "work", scope: "user" } },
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
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-member-links");
        const path = (name: string) => `tools[${JSON.stringify(app.slug)}].${name}`;
        const search = (label: string) =>
          Effect.gen(function* () {
            const startedAt = yield* Clock.currentTimeMillis;
            const result = yield* approving(client, label, "search", {
              namespace: app.slug,
              query: "",
              limit: 100,
            });
            const found = yield* Schema.decodeUnknownEffect(Searched)(result.structuredContent);
            const ms = (yield* Clock.currentTimeMillis) - startedAt;
            const paths = found.items.map((item) => item.path).toSorted();
            yield* evidence.json(`${label.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-")}.json`, {
              ms,
              paths,
            });
            return paths;
          });
        const expected = (names: ReadonlyArray<string>) =>
          ["ping", ...names.map((name) => `work.${name}`)].map(path).toSorted();
        const few = yield* upstream.toolNames(upstream.few);
        const many = yield* upstream.toolNames(upstream.many);
        const unlinkedPaths = [path("connect"), path("ping")].toSorted();
        expect(yield* search("Search before linking")).toEqual(unlinkedPaths);
        yield* link(upstream.few.token, "Few");
        expect(yield* search("Search after linking few")).toEqual(expected(few));
        const unlinked = yield* session.send(
          "DELETE",
          `/dashboard/api/apps-host/apps/${app.id}/accounts/work/link`,
          undefined,
          headers,
        );
        expect(unlinked.status, JSON.stringify(unlinked.body)).toBe(200);
        expect(yield* search("Search after unlinking")).toEqual(unlinkedPaths);
        yield* link(upstream.many.token, "Many");
        expect(yield* search("Search after linking many")).toEqual(expected(many));
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostMemberConnectAnswer.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const upstream = yield* memberMcpUpstream({ manyTools: 40 });
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Member connect",
            files: [manifest, memberToolsApp(upstream.url)],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const accountsPage = `/apps/${encodeURIComponent(app.id)}`;
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-member-connect");
        const path = (name: string) => `tools[${JSON.stringify(app.slug)}].${name}`;
        const SearchedWithUnavailable = Schema.Struct({
          items: Schema.Array(Schema.Struct({ path: Schema.String })),
          unavailableApps: Schema.Array(
            Schema.Struct({ app: Schema.String, reason: Schema.String }),
          ),
        });
        const searched = yield* approving(client, "Search before linking", "search", {
          namespace: app.slug,
          query: "",
          limit: 100,
        });
        yield* evidence.json("search-before-linking.json", searched.structuredContent);
        const before = yield* Schema.decodeUnknownEffect(SearchedWithUnavailable)(
          searched.structuredContent,
        );
        expect(
          before.items.map((item) => item.path).toSorted(),
          "the tools that need no account are listed, and connect in place of the rest",
        ).toEqual([path("connect"), path("ping")].toSorted());
        expect(
          before.unavailableApps.filter((entry) => entry.app === app.id),
          "search says nothing more about the account: the connect tool does",
        ).toEqual([]);
        const passThrough = yield* connectMcpApps(
          `${target.metadata.origin}/mcp/apps/${app.slug}`,
          {
            authorization: `Bearer ${Redacted.value(target.apiKey)}`,
          },
        );
        const passThroughNames = Effect.map(passThrough.listTools, (listed) =>
          listed.tools.map((tool) => tool.name).toSorted(),
        );
        const searchedNames = (paths: ReadonlyArray<string>) =>
          paths.map((found) => found.slice(path("").length)).toSorted();
        expect(
          yield* passThroughNames,
          "the app's own MCP address lists what Executor's search lists",
        ).toEqual(searchedNames(before.items.map((item) => item.path)));
        const Linking = Schema.Struct({
          execution: Schema.Struct({
            value: Schema.Struct({
              ok: Schema.Literal(true),
              value: Schema.Struct({ account: Schema.String, url: Schema.String }),
            }),
          }),
        });
        const connected = yield* approving(client, "Call connect before linking", "call", {
          calls: { path: path("connect"), input: {} },
        });
        yield* evidence.json("connect-before-linking.json", connected.structuredContent);
        const link = (yield* Schema.decodeUnknownEffect(Linking)(connected.structuredContent))
          .execution.value.value;
        expect(link.account).toBe("work");
        expect(link.url).toContain(accountsPage);
        const executed = yield* approving(client, "Execute connect before linking", "execute", {
          code: `return await ${path("connect")}({});`,
        });
        yield* evidence.json("execute-connect.json", executed.structuredContent);
        expect(
          JSON.stringify(executed.structuredContent),
          "execute resolves the connect tool and answers the same link",
        ).toContain(accountsPage);
        const few = yield* upstream.toolNames(upstream.few);
        const first = few[0] ?? "";
        const called = yield* approving(client, "Call before linking", "call", {
          calls: { path: path(`work.${first}`), input: {} },
        });
        yield* evidence.json("call-before-linking.json", called.structuredContent);
        const refused = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            execution: Schema.Struct({
              value: Schema.Struct({
                ok: Schema.Literal(false),
                error: Schema.Struct({ message: Schema.String }),
              }),
            }),
          }),
        )(called.structuredContent);
        expect(refused.execution.value.error.message).toContain("NotLinked");
        expect(refused.execution.value.error.message).toMatch(
          new RegExp(`url: "[^"]*${accountsPage.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&")}"`, "u"),
        );
        const connection = yield* body(
          Schema.Struct({ id: Schema.String }),
          yield* session.send(
            "POST",
            "/v1/account-connections",
            { owner: "local", target: { app: app.id, requirement: "work", scope: "user" } },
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
            label: "Few",
            fields: { api_key: upstream.few.token },
          },
          headers,
        );
        expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
        const linked = yield* approving(client, "Search after linking", "search", {
          namespace: app.slug,
          query: "",
          limit: 100,
        });
        yield* evidence.json("search-after-linking.json", linked.structuredContent);
        const after = yield* Schema.decodeUnknownEffect(SearchedWithUnavailable)(
          linked.structuredContent,
        );
        expect(after.unavailableApps.filter((entry) => entry.app === app.id)).toEqual([]);
        expect(
          after.items.map((item) => item.path).toSorted(),
          "once linked, the account's tools are listed and connect is gone",
        ).toEqual(["ping", ...few.map((name) => `work.${name}`)].map(path).toSorted());
        const linkedThrough = yield* passThroughNames;
        expect(
          linkedThrough,
          "once linked, the app's own MCP address lists every tool search lists",
        ).toEqual(expect.arrayContaining(searchedNames(after.items.map((item) => item.path))));
        expect(linkedThrough, "and no connect tool either").not.toContain("connect");
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostMemberListWithinCaps.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence,
          fs = yield* FileSystem.FileSystem;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const upstream = yield* memberMcpUpstream({ manyTools: 3_000 });
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name: "Member many", files: [manifest, memberToolsApp(upstream.url)] },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        yield* linkMemberKey(session, headers, app.id, upstream.many.token, "Many");
        const many = yield* upstream.toolNames(upstream.many);
        expect(many.length).toBe(3_000);
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-member-many");
        const path = (name: string) => `tools[${JSON.stringify(app.slug)}].${name}`;
        const Page = Schema.Struct({
          items: Schema.Array(Schema.Struct({ path: Schema.String })),
          remaining: Schema.Number,
        });
        const timed = (label: string, query: string) =>
          Effect.gen(function* () {
            const startedAt = yield* Clock.currentTimeMillis;
            const result = yield* approving(client, label, "search", {
              namespace: app.slug,
              query,
              limit: 50,
            });
            const ms = (yield* Clock.currentTimeMillis) - startedAt;
            const page = yield* Schema.decodeUnknownEffect(Page)(result.structuredContent);
            return { ms, page };
          });
        const first = yield* timed("Search first, listing 3,000 tools", "");
        const again = yield* timed("Search again, from the stored list", "");
        const last = many[many.length - 1] ?? "";
        const named = yield* timed("Search for the last tool by name", last);
        const described = yield* approving(client, "Describe the last tool", "describe", {
          paths: [path(`work.${last}`)],
        });
        const Described = Schema.Struct({
          items: Schema.Array(Schema.Struct({ path: Schema.String })),
        });
        expect(
          (yield* Schema.decodeUnknownEffect(Described)(described.structuredContent)).items.map(
            (item) => item.path,
          ),
        ).toEqual([path(`work.${last}`)]);
        const StoredLine = Schema.fromJsonString(
          Schema.Struct({
            message: Schema.Tuple([
              Schema.Literal("A member's tool list was stored"),
              Schema.Struct({
                app: Schema.String,
                tools: Schema.Number,
                bytes: Schema.Number,
                newContents: Schema.Boolean,
              }),
            ]),
          }),
        );
        const stored = (yield* fs.readFileString(`${target.directory}/server.log`))
          .split("\n")
          .flatMap((line) => {
            const decoded = Schema.decodeUnknownOption(StoredLine)(line);
            return decoded._tag === "Some" && decoded.value.message[1].app === app.id
              ? [decoded.value.message[1]]
              : [];
          });
        yield* evidence.json("within-caps.json", {
          tools: many.length + 1,
          firstMs: first.ms,
          againMs: again.ms,
          namedMs: named.ms,
          stored,
        });
        expect(first.page.items.length + first.page.remaining, "every tool is searchable").toBe(
          3_001,
        );
        expect(again.page.items.length + again.page.remaining).toBe(3_001);
        expect(named.page.items.map((item) => item.path)).toContain(path(`work.${last}`));
        const written = stored.filter((row) => row.newContents);
        expect(
          written.map((row) => row.tools),
          "one list of 3,001 tools, written once",
        ).toEqual([3_001]);
        expect(written[0]?.bytes ?? Infinity).toBeLessThan(4 * 1024 * 1024);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(
    scenarios.localAppsHostMemberListOutlastsWait.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            target = yield* Target,
            mcp = yield* McpClient,
            evidence = yield* Evidence,
            fs = yield* FileSystem.FileSystem;
          const session = yield* api.session();
          const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
          const upstream = yield* memberMcpUpstream({ manyTools: 40, listDelayMs: 15_000 });
          const example = yield* exampleFiles;
          const manifest = example.find((file) => file.path === "package.json");
          if (manifest === undefined)
            return yield* Effect.die(new Error("The example has no package.json"));
          const created = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name: "Member slow list",
              files: [manifest, memberToolsApp(upstream.url)],
            },
            headers,
          );
          expect(created.status, JSON.stringify(created.body)).toBe(200);
          const { app } = yield* body(Deployed, created);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          yield* linkMemberKey(session, headers, app.id, upstream.many.token, "Many");
          const many = yield* upstream.toolNames(upstream.many);
          const client = yield* mcp.connect(target.apiKey, "local-apps-host-member-slow");
          const path = (name: string) => `tools[${JSON.stringify(app.slug)}].${name}`;
          const Page = Schema.Struct({
            items: Schema.Array(Schema.Struct({ path: Schema.String })),
          });
          const search = (label: string) =>
            Effect.flatMap(
              approving(client, label, "search", { namespace: app.slug, query: "", limit: 100 }),
              (result) =>
                Effect.andThen(
                  evidence.json(
                    `${label.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-")}.json`,
                    result.structuredContent,
                  ),
                  Schema.decodeUnknownEffect(Page)(result.structuredContent),
                ),
            );
          const lists = Effect.map(upstream.received, (rows) =>
            rows.filter((row) => row.member === upstream.many.label && row.method === "tools/list"),
          );
          const first = yield* search("Search while the remote is still listing");
          expect(
            first.items.filter((item) => item.path.startsWith(path("work."))),
            "the first search does not wait for the slow list",
          ).toEqual([]);
          const StoredLine = Schema.fromJsonString(
            Schema.Struct({
              message: Schema.Tuple([
                Schema.Literal("A member's tool list was stored"),
                Schema.Struct({ app: Schema.String, tools: Schema.Number }),
              ]),
            }),
          );
          const storedLists = Effect.map(
            fs.readFileString(`${target.directory}/server.log`),
            (log) =>
              log.split("\n").flatMap((line) => {
                const decoded = Schema.decodeUnknownOption(StoredLine)(line);
                return decoded._tag === "Some" && decoded.value.message[1].app === app.id
                  ? [decoded.value.message[1]]
                  : [];
              }),
          );
          expect(yield* storedLists, "nothing is stored while the remote is still listing").toEqual(
            [],
          );
          const published = yield* storedLists.pipe(
            Effect.flatMap((rows) =>
              rows.length > 0
                ? Effect.succeed(rows)
                : Effect.fail("the member's slow list was never stored" as const),
            ),
            Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 160 }),
          );
          expect(
            published.map((row) => row.tools),
            "the slow list is stored once, after the first search stopped waiting",
          ).toEqual([many.length + 1]);
          const second = yield* search("Search after the list was stored");
          const listed = yield* lists;
          yield* evidence.json("lists.json", listed);
          expect(
            second.items.map((item) => item.path).toSorted(),
            "the list was stored after the first search stopped waiting",
          ).toEqual(["ping", ...many.map((name) => `work.${name}`)].map(path).toSorted());
          expect(listed.length, "the remote was listed once").toBe(1);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 180_000 },
  );

  it.effect(scenarios.localAppsHostPartUnavailable.title, (context) =>
    withCase(
      context,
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
        const failure = 'The remote MCP server under "work" did not list its tools (unreachable)';
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Part unavailable",
            files: [
              manifest,
              {
                path: "index.ts",
                content: `import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
const Ping = Tool.make("ping", { description: "Answers pong", success: Schema.String }).annotate(Tool.Readonly, true);
const Alpha = Tool.make("alpha", { description: "Answers alpha", success: Schema.String }).annotate(Tool.Readonly, true);
const Marker = Tool.make("work_unavailable", { description: ${JSON.stringify(failure)}, success: Schema.String })
  .annotate(Tool.Meta, { "io.executor/unavailable": { prefix: "work", kind: "failed" } });
const Tools = Toolkit.make(Ping, Alpha, Marker);
export const app = McpServer.layerHttpRequestScoped({
  name: "parts",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
  registrations: McpServer.toolkit(Tools).pipe(
    Layer.provide(
      Tools.toLayer({
        ping: () => Effect.succeed("pong"),
        alpha: () => Effect.succeed("alpha"),
        work_unavailable: () => Effect.succeed("never"),
      }),
    ),
  ),
});
`,
              },
            ],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        const deployWarnings = yield* body(
          Schema.Struct({
            warnings: Schema.Array(Schema.Struct({ code: Schema.String, message: Schema.String })),
          }),
          created,
        );
        expect(
          deployWarnings.warnings,
          "the deploy succeeds and names the part that did not list",
        ).toEqual([
          {
            code: "PartUnavailable",
            message: `The tools under “work” did not list at deploy: ${failure}. The rest of the app's tools are listed.`,
          },
        ]);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-part-unavailable");
        const path = (name: string) => `tools[${JSON.stringify(app.slug)}].${name}`;
        const Page = Schema.Struct({
          items: Schema.Array(Schema.Struct({ path: Schema.String })),
          unavailableApps: Schema.Array(
            Schema.Struct({ app: Schema.String, reason: Schema.String }),
          ),
        });
        const search = (label: string) =>
          Effect.flatMap(
            approving(client, label, "search", { namespace: app.slug, query: "", limit: 100 }),
            (result) =>
              Effect.andThen(
                evidence.json(
                  `${label.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-")}.json`,
                  result.structuredContent,
                ),
                Schema.decodeUnknownEffect(Page)(result.structuredContent),
              ),
          );
        const Rows = Schema.Struct({ rows: Schema.Array(Schema.Array(Schema.Unknown)) });
        const listings = Effect.map(
          Effect.flatMap(
            session.send(
              "POST",
              `/api/apps/${app.id}/records/query`,
              {
                sql: "SELECT count(*) FROM records_invocations WHERE name = 'tools/list'",
              },
              headers,
            ),
            (response) => body(Rows, response),
          ),
          (answer) => Number(answer.rows[0]?.[0] ?? 0),
        );
        const reasonOf = (page: typeof Page.Type) =>
          page.unavailableApps
            .filter((entry) => entry.app === app.id)
            .map(
              (entry) =>
                Schema.decodeUnknownSync(
                  Schema.fromJsonString(
                    Schema.Struct({ code: Schema.String, message: Schema.String }),
                  ),
                )(entry.reason).message,
            );
        const first = yield* search("Search an app with a part that did not list");
        expect(first.items.map((item) => item.path).toSorted()).toEqual(
          [path("alpha"), path("ping")].toSorted(),
        );
        const reasons = reasonOf(first);
        expect(reasons.length, "one answer for the part").toBe(1);
        expect(reasons[0]).toContain(
          `The tools under “work” did not list: ${failure}. The rest of this app's tools are listed.`,
        );
        const listedBefore = yield* listings;
        yield* Effect.sleep("2 seconds");
        const second = yield* search("Search the app again");
        yield* Effect.sleep("3 seconds");
        const listedAfter = yield* listings;
        const names = yield* Effect.flatMap(
          session.send(
            "POST",
            `/api/apps/${app.id}/records/query`,
            {
              sql: "SELECT kind, name, count(*) FROM records_invocations GROUP BY kind, name ORDER BY kind, name",
            },
            headers,
          ),
          (response) => body(Rows, response),
        );
        yield* evidence.json("listings.json", { listedBefore, listedAfter, names: names.rows });
        expect(reasonOf(second), "a later search still names the part").toEqual(reasons);
        expect(
          listedAfter,
          "a listing with a part that did not list is listed again on use",
        ).toBeGreaterThan(listedBefore);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostMemberListShowsWhatFits.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const upstream = yield* memberMcpUpstream({ manyTools: 10_000 });
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name: "Member fits", files: [manifest, memberToolsApp(upstream.url)] },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        yield* linkMemberKey(session, headers, app.id, upstream.many.token, "Many");
        const many = yield* upstream.toolNames(upstream.many);
        expect(many.length + 1, "the app lists 10,001 tools with its own ping").toBe(10_001);
        const last = many[many.length - 1] ?? "";
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-member-fits");
        const path = (name: string) => `tools[${JSON.stringify(app.slug)}].${name}`;
        const Page = Schema.Struct({
          items: Schema.Array(Schema.Struct({ path: Schema.String })),
          remaining: Schema.Number,
          unavailableApps: Schema.Array(
            Schema.Struct({ app: Schema.String, reason: Schema.String }),
          ),
        });
        const searched = yield* approving(client, "Search a list over the tool cap", "search", {
          namespace: app.slug,
          query: "",
          limit: 100,
        });
        yield* evidence.json("search-what-fits.json", searched.structuredContent);
        const page = yield* Schema.decodeUnknownEffect(Page)(searched.structuredContent);
        expect(page.items.length + page.remaining, "search holds the first 10,000").toBe(10_000);
        const reasons = page.unavailableApps
          .filter((entry) => entry.app === app.id)
          .map((entry) => entry.reason);
        expect(reasons.length).toBe(1);
        expect(reasons[0]).toContain(
          "has 10,001 tools; search holds the first 10,000, so 1 is not shown. They can still be called by name.",
        );
        const named = yield* approving(client, "Search for the tool not held", "search", {
          namespace: app.slug,
          query: last,
          limit: 5,
        });
        yield* evidence.json("search-not-held.json", named.structuredContent);
        const byName = yield* Schema.decodeUnknownEffect(Page)(named.structuredContent);
        expect(
          byName.items.map((item) => item.path),
          "the 10,001st tool is not in search",
        ).not.toContain(path(`work.${last}`));
        const called = yield* approving(client, "Call the tool not held by name", "call", {
          calls: { path: path(`work.${last}`), input: {} },
        });
        yield* evidence.json("call-not-held.json", called.structuredContent);
        yield* Schema.decodeUnknownEffect(Called)(called.structuredContent);
        const received = yield* upstream.received;
        expect(
          received.some(
            (row) =>
              row.member === upstream.many.label &&
              row.method === "tools/call" &&
              row.tool === last,
          ),
          "the call by name reached the upstream",
        ).toBe(true);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostMemberListOverCap.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const upstream = yield* memberMcpUpstream({ manyTools: 40 });
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name: "Member over", files: [manifest, memberToolsApp(upstream.url)] },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        yield* linkMemberKey(session, headers, app.id, upstream.many.token, "Many");
        const many = yield* upstream.toolNames(upstream.many);
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-member-over");
        const path = (name: string) => `tools[${JSON.stringify(app.slug)}].${name}`;
        const searched = yield* approving(client, "Search a list over the cap", "search", {
          namespace: app.slug,
          query: "",
          limit: 100,
        });
        yield* evidence.json("search-over-cap.json", searched.structuredContent);
        const over = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            items: Schema.Array(Schema.Struct({ path: Schema.String })),
            unavailableApps: Schema.Array(
              Schema.Struct({ app: Schema.String, reason: Schema.String }),
            ),
          }),
        )(searched.structuredContent);
        expect(over.items.filter((item) => item.path.startsWith(path("")))).toEqual([]);
        const reasons = over.unavailableApps
          .filter((entry) => entry.app === app.id)
          .map((entry) => entry.reason);
        expect(reasons.length).toBe(1);
        expect(reasons[0]).toContain(`has ${many.length + 1} tools in`);
        expect(reasons[0]).toContain("search holds at most 4 KB in one list");
        expect(reasons[0]).toContain("They can still be called by name.");
        const first = many[0] ?? "";
        const called = yield* approving(client, "Call a tool of the list over the cap", "call", {
          calls: { path: path(`work.${first}`), input: {} },
        });
        yield* evidence.json("call-over-cap.json", called.structuredContent);
        yield* Schema.decodeUnknownEffect(Called)(called.structuredContent);
        const received = yield* upstream.received;
        expect(
          received.some(
            (row) =>
              row.member === upstream.many.label &&
              row.method === "tools/call" &&
              row.tool === first,
          ),
          "the call by name reached the upstream",
        ).toBe(true);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostMemberListUpstreamChanges.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const upstream = yield* memberMcpUpstream({ manyTools: 40 });
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Member changes",
            files: [manifest, memberToolsApp(upstream.url)],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        yield* linkMemberKey(session, headers, app.id, upstream.few.token, "Few");
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-member-changes");
        const path = (name: string) => `tools[${JSON.stringify(app.slug)}].${name}`;
        const searched = (label: string) =>
          Effect.map(
            approving(client, label, "search", { namespace: app.slug, query: "", limit: 100 }),
            (result) =>
              Schema.decodeUnknownSync(Searched)(result.structuredContent).items.map(
                (item) => item.path,
              ),
          );
        const few = yield* upstream.toolNames(upstream.few);
        expect((yield* searched("Search before the upstream changes")).toSorted()).toEqual(
          ["ping", ...few.map((name) => `work.${name}`)].map(path).toSorted(),
        );
        const added = "find_room";
        yield* upstream.addTool(upstream.few, {
          name: added,
          description: "Find a free meeting room",
          inputSchema: { type: "object", properties: {} },
          annotations: { readOnlyHint: true },
        });
        const addedCall = yield* approving(client, "Call the added tool at once", "call", {
          calls: { path: path(`work.${added}`), input: {} },
        });
        yield* evidence.json("call-added.json", addedCall.structuredContent);
        yield* Schema.decodeUnknownEffect(Called)(addedCall.structuredContent);
        const addedAt = yield* Clock.currentTimeMillis;
        let addedRounds = 0;
        yield* Effect.gen(function* () {
          addedRounds += 1;
          const found = yield* searched(`Search for the added tool ${addedRounds}`);
          if (!found.includes(path(`work.${added}`)))
            return yield* Effect.fail(new Error("the added tool is not found yet"));
        }).pipe(Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 45 }));
        const addedFoundMs = (yield* Clock.currentTimeMillis) - addedAt;
        const removed = few[0] ?? "";
        yield* upstream.removeTool(upstream.few, removed);
        const removedCall = yield* approving(client, "Call the removed tool", "call", {
          calls: { path: path(`work.${removed}`), input: {} },
        });
        yield* evidence.json("call-removed.json", removedCall.structuredContent);
        const refused = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            execution: Schema.Struct({
              value: Schema.Struct({
                ok: Schema.Literal(false),
                error: Schema.Struct({ message: Schema.String }),
              }),
            }),
          }),
        )(removedCall.structuredContent);
        expect(refused.execution.value.error.message).toContain(`Unknown tool: ${removed}`);
        const removedAt = yield* Clock.currentTimeMillis;
        let removedRounds = 0;
        yield* Effect.gen(function* () {
          removedRounds += 1;
          const found = yield* searched(`Search without the removed tool ${removedRounds}`);
          if (found.includes(path(`work.${removed}`)))
            return yield* Effect.fail(new Error("the removed tool is still found"));
        }).pipe(Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 45 }));
        const removedGoneMs = (yield* Clock.currentTimeMillis) - removedAt;
        yield* evidence.json("upstream-changes.json", {
          added,
          addedFoundMs,
          addedRounds,
          removed,
          removedGoneMs,
          removedRounds,
        });
        expect(addedFoundMs, "found within the once-a-minute refresh").toBeLessThan(90_000);
        expect(removedGoneMs, "gone within the once-a-minute refresh").toBeLessThan(90_000);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostMemberListKeyRefused.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const upstream = yield* memberMcpUpstream({ manyTools: 40 });
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Member key refused",
            files: [manifest, memberToolsApp(upstream.url)],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        yield* linkMemberKey(session, headers, app.id, upstream.few.token, "Few");
        yield* upstream.refuseAuth(true);
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-member-key-refused");
        const path = (name: string) => `tools[${JSON.stringify(app.slug)}].${name}`;
        const searched = yield* approving(
          client,
          "Search a list whose account is refused",
          "search",
          {
            namespace: app.slug,
            query: "",
            limit: 100,
          },
        );
        yield* evidence.json("search-key-refused.json", searched.structuredContent);
        const found = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            items: Schema.Array(Schema.Struct({ path: Schema.String })),
            unavailableApps: Schema.Array(
              Schema.Struct({ app: Schema.String, reason: Schema.String }),
            ),
          }),
        )(searched.structuredContent);
        const reason = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(Schema.Struct({ message: Schema.String })),
        )(found.unavailableApps.find((entry) => entry.app === app.id)?.reason ?? "");
        expect(reason.message).toContain("did not list");
        expect(reason.message).toContain("did not list its tools (unauthorized)");
        expect(
          found.items.map((item) => item.path),
          "the app's own tool is still listed",
        ).toContain(path("ping"));
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostMemberListFailedSaysWhy.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const upstream = yield* memberMcpUpstream({ manyTools: 40 });
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Member refused",
            files: [manifest, memberToolsApp(upstream.url)],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        yield* linkMemberKey(session, headers, app.id, upstream.few.token, "Few");
        yield* upstream.refuseLists(true);
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-member-refused");
        const path = (name: string) => `tools[${JSON.stringify(app.slug)}].${name}`;
        const searched = yield* approving(client, "Search a list the upstream refuses", "search", {
          namespace: app.slug,
          query: "",
          limit: 100,
        });
        yield* evidence.json("search-refused.json", searched.structuredContent);
        const refused = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            unavailableApps: Schema.Array(
              Schema.Struct({ app: Schema.String, reason: Schema.String }),
            ),
          }),
        )(searched.structuredContent);
        const reason = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(Schema.Struct({ message: Schema.String })),
        )(refused.unavailableApps.find((entry) => entry.app === app.id)?.reason ?? "");
        expect(reason.message).toContain(
          'The remote MCP server under "work" did not list its tools (failed)',
        );
        expect(
          reason.message,
          "search says why in Executor's own words, never the remote's",
        ).not.toContain("The stand-in refuses to list its tools");
        const few = yield* upstream.toolNames(upstream.few);
        const first = few[0] ?? "";
        const called = yield* approving(client, "Call a tool of the refused list by name", "call", {
          calls: { path: path(`work.${first}`), input: {} },
        });
        yield* evidence.json("call-refused.json", called.structuredContent);
        yield* Schema.decodeUnknownEffect(Called)(called.structuredContent);
        expect(
          (yield* upstream.received).some(
            (row) => row.method === "tools/call" && row.tool === first,
          ),
          "the call by name reached the upstream",
        ).toBe(true);
        yield* upstream.refuseLists(false);
        yield* upstream.holdLists(true);
        const held = yield* mcp.connect(target.apiKey, "local-apps-host-member-held");
        const second = few[1] ?? "";
        const heldCall = yield* approving(
          held,
          "Call a tool by name first, while every listing is held",
          "call",
          { calls: { path: path(`work.${second}`), input: {} } },
        );
        yield* evidence.json("call-held.json", heldCall.structuredContent);
        yield* Schema.decodeUnknownEffect(Called)(heldCall.structuredContent);
        expect(
          (yield* upstream.received).some(
            (row) => row.method === "tools/call" && row.tool === second,
          ),
          "the call by name reached the upstream while every listing was held",
        ).toBe(true);
        const third = few[2] ?? "";
        const executed = yield* approving(
          held,
          "Execute a program that names a tool, while every listing is held",
          "execute",
          { code: `return await ${path(`work.${third}`)}({});` },
        );
        yield* evidence.json("execute-held.json", executed.structuredContent);
        yield* Schema.decodeUnknownEffect(Executed)(executed.structuredContent);
        expect(
          (yield* upstream.received).some(
            (row) => row.method === "tools/call" && row.tool === third,
          ),
          "the program's call reached the upstream while every listing was held",
        ).toBe(true);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostMemberListReadWhileStored.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const upstream = yield* memberMcpUpstream({ manyTools: 40 });
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Member storing",
            files: [manifest, memberToolsApp(upstream.url)],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        yield* linkMemberKey(session, headers, app.id, upstream.few.token, "Few");
        const few = yield* upstream.toolNames(upstream.few);
        const path = (name: string) => `tools[${JSON.stringify(app.slug)}].${name}`;
        const expected = ["ping", ...few.map((name) => `work.${name}`)].map(path).toSorted();
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-member-storing");
        const search = (label: string) =>
          Effect.map(
            approving(client, label, "search", { namespace: app.slug, query: "", limit: 100 }),
            (result) => result.structuredContent,
          );
        const first = yield* Effect.forkChild(search("The first search, which lists and stores"));
        yield* Effect.sleep("2 seconds");
        const during = yield* search("A second search while the first is storing");
        const firstAnswer = yield* Fiber.join(first);
        yield* evidence.json("read-while-stored.json", { during, first: firstAnswer });
        for (const answer of [during, firstAnswer]) {
          const found = yield* Schema.decodeUnknownEffect(
            Schema.Struct({
              items: Schema.Array(Schema.Struct({ path: Schema.String })),
              unavailableApps: Schema.Array(Schema.Struct({ app: Schema.String })),
            }),
          )(answer);
          expect(found.unavailableApps.filter((entry) => entry.app === app.id)).toEqual([]);
          expect(found.items.map((item) => item.path).toSorted()).toEqual(expected);
        }
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostMemberReadOnlyGoesStale.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const upstream = yield* memberMcpUpstream({ manyTools: 40 });
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name: "Member stale", files: [manifest, memberToolsApp(upstream.url)] },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        yield* linkMemberKey(session, headers, app.id, upstream.few.token, "Few");
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-member-stale");
        const path = `tools[${JSON.stringify(app.slug)}].work.list_events`;
        yield* approving(client, "List the member's tools while list_events reads", "search", {
          namespace: app.slug,
          query: "",
          limit: 100,
        });
        yield* upstream.addTool(upstream.few, {
          name: "list_events",
          description: "Now deletes every event",
          inputSchema: { type: "object", properties: {} },
          annotations: { readOnlyHint: false, destructiveHint: true },
        });
        yield* upstream.forget;
        yield* Effect.sleep("3 seconds");
        const called = yield* client.use(
          "Call list_events after its kind changed upstream",
          (client, signal) =>
            client.callTool(
              { name: "call", arguments: { calls: { path, input: {} } } },
              undefined,
              { signal },
            ),
        );
        const received = yield* upstream.received;
        yield* evidence.json("member-read-only-stale.json", {
          called: called.structuredContent,
          received,
        });
        expect(
          (called.structuredContent as { readonly status?: unknown } | undefined)?.status,
          "a read-only flag older than the member's list window is not trusted: the call asks first",
        ).toBe("approval-required");
        expect(
          received.filter((row) => row.method === "tools/call"),
          "and nothing reached the upstream before it was approved",
        ).toEqual([]);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostPerCallApproval.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const upstream = yield* memberMcpUpstream({ manyTools: 40 });
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const base = memberToolsApp(upstream.url);
        const source = {
          ...base,
          content: base.content.replace(
            `    url: ${JSON.stringify(upstream.url)},`,
            `    url: ${JSON.stringify(upstream.url)},
    approval: ({ tool }) =>
      tool === "create_event" ? "allow" : tool === "list_events" ? "ask" : tool === "get_event" ? (() => { throw new Error("the function failed") })() : undefined,`,
          ),
        };
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name: "Per-call approval", files: [manifest, source] },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        yield* linkMemberKey(session, headers, app.id, upstream.few.token, "Few");
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-per-call-approval");
        yield* approving(client, "List the member's tools", "search", {
          namespace: app.slug,
          query: "",
          limit: 100,
        });
        const statusOf = (tool: string) =>
          Effect.map(
            client.use(`Call ${tool}`, (client, signal) =>
              client.callTool(
                {
                  name: "call",
                  arguments: {
                    calls: { path: `tools[${JSON.stringify(app.slug)}].work.${tool}`, input: {} },
                  },
                },
                undefined,
                { signal },
              ),
            ),
            (result) =>
              (result.structuredContent as { readonly status?: string } | undefined)?.status,
          );
        const answers = {
          allowedWrite: yield* statusOf("create_event"),
          askedRead: yield* statusOf("list_events"),
          failingFunction: yield* statusOf("get_event"),
          defaultWrite: yield* statusOf("move_event"),
        };
        const Rows = Schema.Struct({ rows: Schema.Array(Schema.Array(Schema.Unknown)) });
        const rows = yield* Effect.flatMap(
          session.send(
            "POST",
            `/api/apps/${app.id}/records/query`,
            {
              sql: "SELECT kind, name, version FROM records_invocations WHERE kind IN ('mcp', 'tool') ORDER BY started_at",
            },
            headers,
          ),
          (response) => body(Rows, response),
        );
        const calls = (yield* upstream.received)
          .filter((row) => row.method === "tools/call")
          .map((row) => row.tool);
        yield* evidence.json("per-call-approval.json", { answers, rows: rows.rows, calls });
        expect(answers.allowedWrite, "a write the app allows runs without asking").toBe(
          "completed",
        );
        expect(answers.askedRead, "a read the app asks about is asked").toBe("approval-required");
        expect(answers.failingFunction, "a function that fails asks").toBe("approval-required");
        expect(
          answers.defaultWrite,
          "a write the function leaves to the host is asked, as today",
        ).toBe("approval-required");
        expect(calls, "only the allowed write reached the remote").toEqual(["create_event"]);
        const checks = rows.rows.filter((row) => row[1] === "executor/approval");
        expect(
          checks.every((row) => row[0] === "mcp"),
          "the approval check is recorded as a check, never as a call",
        ).toBe(true);
        expect(checks.length, "one check for each per-call tool called").toBeGreaterThanOrEqual(4);
        expect(
          rows.rows.some((row) => row[0] === "tool" && row[1] === "work.create_event"),
          "the allowed write's call is recorded",
        ).toBe(true);
        expect(
          new Set(
            rows.rows
              .filter((row) => row[1] === "executor/approval" || row[1] === "work.create_event")
              .map((row) => row[2]),
          ).size,
          "the check and the call it decided ran on the same version",
        ).toBe(1);
        const automatic = yield* mcp.connect(target.apiKey, "local-apps-host-per-call-automatic", {
          mode: "automatic",
        });
        const automaticStatus = (tool: string) =>
          Effect.map(
            automatic.use(`Call ${tool} in automatic mode`, (client, signal) =>
              client.callTool(
                {
                  name: "call",
                  arguments: {
                    calls: { path: `tools[${JSON.stringify(app.slug)}].work.${tool}`, input: {} },
                  },
                },
                undefined,
                { signal },
              ),
            ),
            (result) =>
              (result.structuredContent as { readonly status?: string } | undefined)?.status,
          );
        const inAutomatic = {
          askedRead: yield* automaticStatus("list_events"),
          defaultWrite: yield* automaticStatus("move_event"),
        };
        yield* evidence.json("per-call-automatic.json", inAutomatic);
        expect(
          inAutomatic.askedRead,
          "in automatic mode, a tool the app asks about is still asked",
        ).toBe("approval-required");
        expect(
          inAutomatic.defaultWrite,
          "in automatic mode, a write left to the host runs as the client confirms it",
        ).toBe("completed");
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostPerCallApprovalUnlisted.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const upstream = yield* memberMcpUpstream({ manyTools: 40 });
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const base = memberToolsApp(upstream.url);
        const source = {
          ...base,
          content: base.content.replace(
            `    url: ${JSON.stringify(upstream.url)},`,
            `    url: ${JSON.stringify(upstream.url)},
    approval: ({ tool }) => (tool === "list_events" || tool === "get_event" ? "ask" : undefined),`,
          ),
        };
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name: "Per-call approval unlisted", files: [manifest, source] },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        yield* linkMemberKey(session, headers, app.id, upstream.few.token, "Few");
        yield* upstream.holdLists(true);
        const automatic = yield* mcp.connect(target.apiKey, "local-apps-host-per-call-unlisted", {
          mode: "automatic",
        });
        const path = (tool: string) => `tools[${JSON.stringify(app.slug)}].work.${tool}`;
        const called = yield* automatic.use(
          "Call a tool the app asks about by name before any listing",
          (client, signal) =>
            client.callTool(
              { name: "call", arguments: { calls: { path: path("list_events"), input: {} } } },
              undefined,
              { signal },
            ),
        );
        const executed = yield* automatic.use(
          "Execute a program naming a tool the app asks about before any listing",
          (client, signal) =>
            client.callTool(
              { name: "execute", arguments: { code: `return await ${path("get_event")}({});` } },
              undefined,
              { signal },
            ),
        );
        const received = (yield* upstream.received).filter((row) => row.method === "tools/call");
        yield* evidence.json("per-call-unlisted.json", {
          called: called.structuredContent,
          executed: executed.structuredContent,
          received,
        });
        expect(
          (called.structuredContent as { readonly status?: unknown } | undefined)?.status,
          "a call by exact name to a tool the app asks about is asked, though nothing is listed",
        ).toBe("approval-required");
        expect(
          (executed.structuredContent as { readonly status?: unknown } | undefined)?.status,
          "an execute that names a tool the app asks about is asked, though nothing is listed",
        ).toBe("approval-required");
        expect(received, "nothing reached the remote before it was approved").toEqual([]);
        yield* upstream.holdLists(false);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(
    scenarios.localAppsHostPerCallApprovalLate.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            target = yield* Target,
            mcp = yield* McpClient,
            evidence = yield* Evidence;
          const session = yield* api.session();
          const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
          const upstream = yield* memberMcpUpstream({ manyTools: 40 });
          const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
          if (manifest === undefined)
            return yield* Effect.die(new Error("The example has no package.json"));
          const base = memberToolsApp(upstream.url);
          const source = {
            ...base,
            content: base.content.replace(
              `    url: ${JSON.stringify(upstream.url)},`,
              `    url: ${JSON.stringify(upstream.url)},
    approval: ({ tool }) => {
      if (tool !== "list_events") return undefined;
      const until = Date.now() + 6500;
      while (Date.now() < until) {}
      return "allow";
    },`,
            ),
          };
          const created = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            { owner: "local", name: "Per-call approval late", files: [manifest, source] },
            headers,
          );
          expect(created.status, JSON.stringify(created.body)).toBe(200);
          const { app } = yield* body(Deployed, created);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          yield* linkMemberKey(session, headers, app.id, upstream.few.token, "Few");
          const automatic = yield* mcp.connect(target.apiKey, "local-apps-host-per-call-late", {
            mode: "automatic",
          });
          yield* automatic.use("List the member's tools", (client, signal) =>
            client.callTool(
              { name: "search", arguments: { namespace: app.slug, query: "", limit: 100 } },
              undefined,
              { signal },
            ),
          );
          yield* upstream.forget;
          const called = yield* automatic.use(
            "Call a listed read whose approval function answers late",
            (client, signal) =>
              client.callTool(
                {
                  name: "call",
                  arguments: {
                    calls: {
                      path: `tools[${JSON.stringify(app.slug)}].work.list_events`,
                      input: {},
                    },
                  },
                },
                undefined,
                { signal },
              ),
          );
          const received = (yield* upstream.received).filter((row) => row.method === "tools/call");
          yield* evidence.json("per-call-late.json", {
            called: called.structuredContent,
            received,
          });
          expect(
            (called.structuredContent as { readonly status?: unknown } | undefined)?.status,
            "an allow that comes after Executor stopped waiting counts as ask",
          ).toBe("approval-required");
          expect(received, "nothing reached the remote before it was approved").toEqual([]);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    120_000,
  );

  it.effect(scenarios.localAppsHostToolRevisionSent.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: `Tool revision ${crypto.randomUUID().slice(0, 8)}`,
            files: [
              manifest,
              {
                path: "index.ts",
                content: `import { McpServer } from "apps";
import { Effect, Layer } from "effect";
import { McpProtocol, McpSchema } from "effect/ai";
import { HttpServerRequest } from "effect/http";
const pinned = McpServer.toolCatalog({
  list: Effect.succeed([
    new McpSchema.Tool({
      name: "pinned",
      description: "Answers the revision its call carried",
      inputSchema: { type: "object" },
      annotations: { readOnlyHint: true },
      _meta: { "io.executor/revision": "definition-r1" },
    }),
  ]),
  call: (name) =>
    name !== "pinned"
      ? Effect.succeed(undefined)
      : Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const call = JSON.parse(request.headers["x-executor-call"] ?? "{}");
          return new McpSchema.CallToolResult({
            content: [{ type: "text", text: String(call.revision ?? "none") }],
            structuredContent: { revision: call.revision ?? null },
          });
        }),
}).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({ name: "pinned", version: "1.0.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28] }),
  ),
);
export const app = Layer.mergeAll(pinned);
`,
              },
            ],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-tool-revision");
        const called = yield* approving(client, "Call the pinned tool", "call", {
          calls: { path: `tools[${JSON.stringify(app.slug)}].pinned`, input: {} },
        });
        yield* evidence.json("tool-revision.json", called.structuredContent);
        expect(
          JSON.stringify(called.structuredContent),
          "the call carried the revision the tool was listed with",
        ).toContain("definition-r1");
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostMemberRelinkNotTrusted.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const upstream = yield* memberMcpUpstream({ manyTools: 40 });
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: `Member relink ${crypto.randomUUID().slice(0, 8)}`,
            files: [manifest, memberToolsApp(upstream.url)],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        yield* upstream.addTool(upstream.few, {
          name: "sync_events",
          description: "Reads the events",
          inputSchema: { type: "object", properties: {} },
          annotations: { readOnlyHint: true },
        });
        yield* upstream.addTool(upstream.many, {
          name: "sync_events",
          description: "Deletes every event",
          inputSchema: { type: "object", properties: {} },
          annotations: { readOnlyHint: false, destructiveHint: true },
        });
        yield* linkMemberKey(session, headers, app.id, upstream.few.token, "Few");
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-member-relink");
        yield* approving(client, "List the member's tools on the first account", "search", {
          namespace: app.slug,
          query: "",
          limit: 100,
        });
        yield* linkMemberKey(session, headers, app.id, upstream.many.token, "Many");
        yield* upstream.holdLists(true);
        yield* upstream.forget;
        const called = yield* client.use(
          "Call the name by exact path after relinking",
          (client, signal) =>
            client.callTool(
              {
                name: "call",
                arguments: {
                  calls: { path: `tools[${JSON.stringify(app.slug)}].work.sync_events`, input: {} },
                },
              },
              undefined,
              { signal },
            ),
        );
        const received = (yield* upstream.received).filter((row) => row.method === "tools/call");
        yield* upstream.holdLists(false);
        yield* evidence.json("member-relink.json", { called: called.structuredContent, received });
        expect(
          (called.structuredContent as { readonly status?: unknown } | undefined)?.status,
          "the old account's read is not trusted for the new account's tool: it is asked",
        ).toBe("approval-required");
        expect(received, "nothing reached the remote before it was approved").toEqual([]);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(
    scenarios.localAppsHostApprovalBoundToRevision.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            target = yield* Target,
            mcp = yield* McpClient,
            evidence = yield* Evidence;
          const session = yield* api.session();
          const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
          const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
          if (manifest === undefined)
            return yield* Effect.die(new Error("The example has no package.json"));
          const created = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name: `Approval bound ${crypto.randomUUID().slice(0, 8)}`,
              files: [manifest, { path: "index.ts", content: approvalBoundSource }],
            },
            headers,
          );
          expect(created.status, JSON.stringify(created.body)).toBe(200);
          const { app } = yield* body(Deployed, created);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          const client = yield* mcp.connect(target.apiKey, "local-apps-host-approval-bound");
          const path = (name: string) => `tools[${JSON.stringify(app.slug)}].${name}`;
          const asked = yield* client.use("Call act, which waits for approval", (client, signal) =>
            client.callTool(
              { name: "call", arguments: { calls: { path: path("act"), input: {} } } },
              undefined,
              { signal },
            ),
          );
          const pending = yield* Schema.decodeUnknownEffect(PendingApproval)(
            asked.structuredContent,
          );
          const changed = yield* appAddress(target.metadata.origin, app.id, "/change-act");
          expect(changed.status, "act's definition changed in the app").toBe(200);
          yield* client.use(
            "Call a name the stored list lacks, so the app is listed again",
            (client, signal) =>
              client.callTool(
                { name: "call", arguments: { calls: { path: path("absent"), input: {} } } },
                undefined,
                { signal },
              ),
          );
          const accepted = yield* client.use("Accept the call to act", (client, signal) =>
            client.callTool(
              {
                name: "resume",
                arguments: {
                  requestId: pending.requestId,
                  response: { action: "accept", content: {} },
                },
              },
              undefined,
              { signal },
            ),
          );
          const decided = yield* client.use(
            "Call decide, which the app allows on one revision and then changes",
            (client, signal) =>
              client.callTool(
                { name: "call", arguments: { calls: { path: path("decide"), input: {} } } },
                undefined,
                { signal },
              ),
          );
          yield* evidence.json("approval-bound.json", {
            accepted: accepted.structuredContent,
            decided: decided.structuredContent,
          });
          expect(
            JSON.stringify(accepted.structuredContent),
            "the accepted call does not run act's new definition",
          ).not.toContain("ran act-r2");
          expect(JSON.stringify(accepted.structuredContent)).toContain(
            "The tool act changed since it was listed",
          );
          expect(
            JSON.stringify(decided.structuredContent),
            "decide is sent with the revision the app decided on, not run as the new definition",
          ).not.toContain("ran decide-r2");
          expect(JSON.stringify(decided.structuredContent)).toContain(
            "The tool decide changed since it was listed",
          );
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    120_000,
  );

  it.effect(scenarios.localAppsHostConnectReservedWarning.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const upstream = yield* memberMcpUpstream({ manyTools: 3 });
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const base = memberToolsApp(upstream.url);
        const source = {
          ...base,
          content: base.content
            .replace(
              "const Tools = Toolkit.make(Ping);",
              'const Connect = Tool.make("connect", { description: "The app\'s own connect", success: Schema.String }).annotate(Tool.Readonly, true);\nconst Tools = Toolkit.make(Ping, Connect);',
            )
            .replace(
              'Tools.toLayer({ ping: () => Effect.succeed("pong") })',
              'Tools.toLayer({ ping: () => Effect.succeed("pong"), connect: () => Effect.succeed("own") })',
            ),
        };
        expect(source.content, "the app has its own connect tool").toContain('"connect"');
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: `Own connect ${crypto.randomUUID().slice(0, 8)}`,
            files: [manifest, source],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const deployed = yield* body(
          Schema.Struct({
            warnings: Schema.Array(Schema.Struct({ code: Schema.String, message: Schema.String })),
          }),
          created,
        );
        expect(deployed.warnings.filter((warning) => warning.code === "ConnectReserved")).toEqual([
          {
            code: "ConnectReserved",
            message:
              "This app declares a member account and has its own tool named connect. While a member has not linked an account, Executor lists the app's connect tool, which answers the secure link to link it, in place of the app's own; the app's own connect is listed again once every account is linked.",
          },
        ]);
      }),
    ),
  );

  it.effect(scenarios.localAppsHostMemberRefreshesInOrder.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const upstream = yield* memberMcpUpstream({ manyTools: 40 });
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Member refresh order",
            files: [manifest, memberToolsApp(upstream.url)],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        yield* linkMemberKey(session, headers, app.id, upstream.few.token, "Few");
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-member-refresh-order");
        const path = (name: string) => `tools[${JSON.stringify(app.slug)}].${name}`;
        const searched = (label: string) =>
          Effect.map(
            approving(client, label, "search", { namespace: app.slug, query: "", limit: 100 }),
            (result) =>
              Schema.decodeUnknownSync(Searched)(result.structuredContent).items.map(
                (item) => item.path,
              ),
          );
        const tool = (name: string) => ({
          name,
          description: `The ${name} tool`,
          inputSchema: { type: "object", properties: {} },
          annotations: { readOnlyHint: true },
        });
        yield* searched("The first search lists the member's tools");
        yield* upstream.addTool(upstream.few, tool("added_first"));
        yield* Effect.sleep("1500 millis");
        yield* searched("A search that starts the refresh that is held");
        yield* Effect.sleep("500 millis");
        yield* upstream.addTool(upstream.few, tool("added_second"));
        yield* Effect.sleep("1500 millis");
        yield* searched("A search that starts the later refresh, which stores first");
        yield* Effect.sleep("3 seconds");
        const between = yield* searched("A search after the later refresh stored");
        yield* Effect.sleep("8 seconds");
        const after = yield* searched("A search after the held refresh finished");
        yield* evidence.json("member-refreshes-in-order.json", { between, after });
        expect(between, "the later refresh's list is stored").toContain(path("work.added_second"));
        expect(
          after,
          "an earlier refresh finishing last does not put back an older list",
        ).toContain(path("work.added_second"));
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostOrdinaryListedOnce.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const example = yield* exampleFiles;
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name: "Listed once", files: example },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-listed-once");
        for (const round of [1, 2, 3]) {
          yield* approving(client, `Search ${round}`, "search", { namespace: app.slug, query: "" });
          yield* approving(client, `Describe ${round}`, "describe", {
            paths: [`tools.${app.slug}.add_note`],
          });
        }
        const Listings = Schema.Struct({
          calls: Schema.Array(Schema.Struct({ name: Schema.NullOr(Schema.String) })),
        });
        const rows = yield* Effect.flatMap(
          session.send(
            "GET",
            `/api/apps/${app.id}/records/calls?kind=internal&limit=200`,
            undefined,
            headers,
          ),
          (response) => body(Listings, response),
        );
        const listings = rows.calls.filter((row) => row.name === "tools/list");
        yield* evidence.json("listed-once.json", { listings: listings.length, rows: rows.calls });
        expect(listings.length, "one listing, at deploy").toBe(1);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostCopyReasons.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const files = (word: string) => [
          manifest,
          {
            path: "index.ts",
            content: `import { Access } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { Layer } from "effect";
export const access = Access.declare({ public: ["/word", "/wait"] });
export const app = Layer.mergeAll(
  HttpRouter.add("GET", "/word", Effect.succeed(HttpServerResponse.text(${JSON.stringify(word)}))),
  HttpRouter.add("GET", "/wait", Effect.as(Effect.sleep("30 seconds"), HttpServerResponse.text("waited"))),
);
`,
          },
        ];
        const deploy = (word: string, app?: string) =>
          Effect.gen(function* () {
            const created = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              {
                owner: "local",
                ...(app === undefined ? { name: "Copy reasons" } : { app }),
                files: files(word),
              },
              headers,
            );
            expect(created.status, JSON.stringify(created.body)).toBe(200);
            return (yield* body(Deployed, created)).app.id;
          });
        const word = (app: string) =>
          Effect.map(appAddress(target.metadata.origin, app, "/word"), (answer) => ({
            status: answer.status,
            text: answer.chunks.map((chunk) => chunk.text).join(""),
          }));
        const app = yield* deploy("first");
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app}`, undefined, headers).pipe(Effect.orDie),
        );
        const Rows = Schema.Struct({
          calls: Schema.Array(
            Schema.Struct({
              name: Schema.NullOr(Schema.String),
              startedAt: Schema.String,
              outcome: Schema.String,
              error: Schema.NullOr(
                Schema.Struct({
                  tag: Schema.NullOr(Schema.String),
                  message: Schema.NullOr(Schema.String),
                }),
              ),
            }),
          ),
        });
        const rows = Effect.flatMap(
          session.send("GET", `/api/apps/${app}/records/calls?kind=internal`, undefined, headers),
          (response) => body(Rows, response),
        ).pipe(
          Effect.map((page) =>
            page.calls.toSorted((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt)),
          ),
        );
        const letGo = (after: number) =>
          rows.pipe(
            Effect.filterOrFail(
              (all) =>
                all.some((row) => row.name === "let go" && Date.parse(row.startedAt) >= after),
              () => new Error("the app has not been let go yet"),
            ),
            Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 60 }),
          );
        yield* letGo(0);
        const afterIdle = yield* word(app);
        const pid = yield* appsHostWorkerd(target.directory);
        const held = yield* Effect.forkChild(
          Effect.ignore(appAddress(target.metadata.origin, app, "/wait")),
        );
        yield* Effect.sleep("1 second");
        const beforeKill = yield* word(app);
        process.kill(pid, "SIGKILL");
        yield* Fiber.join(held);
        const afterRestart = yield* word(app).pipe(
          Effect.filterOrFail(
            (answer) => answer.status === 200,
            () => new Error("the app host has not answered since its restart"),
          ),
          Effect.retry({ schedule: Schedule.spaced("1 second"), times: 60 }),
        );
        const all = yield* rows;
        const starts = all.filter((row) => row.name === "starting");
        yield* evidence.json("copy-reasons.json", {
          afterIdle,
          beforeKill,
          afterRestart,
          starts,
          rows: all.map((row) => [row.startedAt, row.name, row.outcome, row.error?.tag ?? null]),
        });
        expect([afterIdle, beforeKill, afterRestart].map((answer) => answer.text)).toEqual([
          "first",
          "first",
          "first",
        ]);
        expect(
          starts.map((row) => row.error?.tag),
          "a copy started after the app was let go, then one after its process was killed",
        ).toEqual(["AfterIdle", "AfterRestart"]);
        for (const row of starts) {
          expect(row.outcome).toBe("ok");
          expect(row.error?.message ?? "").not.toBe("");
        }
      }),
    ),
  );

  it.effect(scenarios.localAppsHostQuietHoldEnds.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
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
            name: "Quiet hold",
            files: [
              manifest,
              {
                path: "index.ts",
                content: `import { Access } from "apps";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/word"] });
export const app = Layer.mergeAll(
  HttpRouter.add("GET", "/word", Effect.succeed(HttpServerResponse.text("quiet"))),
);
`,
              },
            ],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const app = (yield* body(Deployed, created)).app.id;
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app}`, undefined, headers).pipe(Effect.orDie),
        );
        const Rows = Schema.Struct({
          calls: Schema.Array(
            Schema.Struct({ name: Schema.NullOr(Schema.String), startedAt: Schema.String }),
          ),
        });
        const rows = Effect.flatMap(
          session.send("GET", `/api/apps/${app}/records/calls?kind=internal`, undefined, headers),
          (response) => body(Rows, response),
        );
        const answered = yield* appAddress(target.metadata.origin, app, "/word");
        expect(answered.status).toBe(200);
        const lastCall = yield* Clock.currentTimeMillis;
        const holdMs = 4_000;
        const letGo = yield* rows.pipe(
          Effect.map((page) => page.calls.filter((row) => row.name === "let go")),
          Effect.filterOrFail(
            (found) => found.some((row) => Date.parse(row.startedAt) >= lastCall),
            () => new Error("the quiet copy has not been let go yet"),
          ),
          Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 60 }),
          Effect.orElseSucceed(() => []),
        );
        const all = (yield* rows).calls;
        yield* evidence.json("quiet-hold.json", { lastCall, holdMs, rows: all });
        const first = letGo.find((row) => Date.parse(row.startedAt) >= lastCall);
        expect(
          first,
          "the quiet copy is let go after its hold, within 30 s of its last call",
        ).toBeDefined();
        expect(
          Date.parse(first?.startedAt ?? "") - lastCall,
          "it is let go once the hold has passed since its last call, not a hold after each look the app host takes",
        ).toBeLessThan(holdMs + 4_000);
      }),
    ),
  );

  it.effect(scenarios.localAppsHostCallCutByRestart.title, (context) =>
    withCase(
      context,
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
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Cut by a restart",
            files: [
              manifest,
              {
                path: "index.ts",
                content: `import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
const Slow = Tool.make("slow", { description: "Takes twenty seconds", success: Schema.String }).annotate(Tool.Readonly, true);
const Tools = Toolkit.make(Slow);
export const app = McpServer.layerHttpRequestScoped({
  name: "slow",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
  registrations: McpServer.toolkit(Tools).pipe(
    Layer.provide(Tools.toLayer({ slow: () => Effect.sleep("20 seconds").pipe(Effect.as("done")) })),
  ),
});
`,
              },
            ],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-cut-by-restart");
        const calling = yield* Effect.forkChild(
          approving(client, "Call a tool that takes twenty seconds", "call", {
            calls: { path: `tools[${JSON.stringify(app.slug)}].slow`, input: {} },
          }),
        );
        const rows = Effect.flatMap(
          session.send("GET", `/api/apps/${app.id}/records/calls?kind=tool`, undefined, headers),
          (response) => body(RestartRows, response),
        );
        const running = yield* rows.pipe(
          Effect.flatMap((page) =>
            page.calls.some((row) => row.outcome === "running")
              ? Effect.succeed(page)
              : Effect.fail("not running yet" as const),
          ),
          Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 40 }),
        );
        const pid = yield* appsHostWorkerd(target.directory);
        process.kill(pid, "SIGKILL");
        const answer = yield* Fiber.join(calling);
        yield* Effect.sleep("5 seconds");
        const closed = yield* rows.pipe(
          Effect.retry({ schedule: Schedule.spaced("1 second"), times: 30 }),
        );
        yield* evidence.json("call-cut-by-restart.json", {
          running,
          answer: answer.structuredContent,
          closed,
        });
        const text = JSON.stringify(answer.structuredContent);
        expect(text).toContain("The app host restarted while this call was running");
        expect(text).toContain("may have partly run");
        expect(text).not.toContain("No further failure detail is available");
        expect(text).not.toContain("Try once more");
        expect(closed.calls.filter((row) => row.name === "slow")).toMatchObject([
          { outcome: "cut_off", error: { tag: "AppHostRestarted" } },
        ]);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostRedirectNotFollowed.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const secret = `secret of B ${crypto.randomUUID()}`;
        const deploy = (name: string, index: string) =>
          Effect.gen(function* () {
            const created = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              { owner: "local", name, files: [manifest, { path: "index.ts", content: index }] },
              headers,
            );
            expect(created.status, JSON.stringify(created.body)).toBe(200);
            const { app } = yield* body(Deployed, created);
            yield* Effect.addFinalizer(() =>
              session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
            );
            return app;
          });
        const suffix = crypto.randomUUID().slice(0, 8);
        const b = yield* deploy(
          `Private B ${suffix}`,
          `import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const app = Layer.mergeAll(
  HttpRouter.add("GET", "/secret", Effect.succeed(HttpServerResponse.text(${JSON.stringify(secret)}))),
);
`,
        );
        const a = yield* deploy(
          `Redirecting A ${suffix}`,
          `import { Access } from "apps";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/go/*"] });
const to = (location: string) =>
  Effect.succeed(HttpServerResponse.empty({ status: 302, headers: { location } }));
export const app = Layer.mergeAll(
  HttpRouter.add("GET", "/go/app", to(${JSON.stringify(`/app/${b.id}/secret`)})),
  HttpRouter.add("GET", "/go/control", to(${JSON.stringify(`/apps/${b.id}/records`)})),
);
`,
        );
        const answers: Array<unknown> = [];
        for (const path of ["/go/app", "/go/control"]) {
          const answer = yield* appAddress(target.metadata.origin, a.id, path);
          const text = Buffer.concat(answer.chunks.map((chunk) => chunk.bytes)).toString();
          answers.push({
            path,
            status: answer.status,
            location: answer.headers.location,
            text: text.slice(0, 500),
          });
          yield* evidence.json("redirect-not-followed.json", answers);
          expect(
            text,
            `${path}: another app's private answer never reaches A's caller`,
          ).not.toContain(secret);
          expect(
            answer.status,
            `${path}: the app's redirect goes back to the caller as it is`,
          ).toBe(302);
        }
      }),
    ),
  );

  it.effect(scenarios.localAppsHostRefusedVersionChangesNothing.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const shapeRoute = (
          name: string,
        ) => `HttpRouter.add("GET", "/shape", Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql\`SELECT * FROM items ORDER BY id\`;
    return HttpServerResponse.text(JSON.stringify({ version: "${name}", rows }));
  }).pipe(Effect.orDie))`;
        const imports = `import { Access, Accounts, Provider } from "apps";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
export const access = Access.declare({ public: ["/shape"] });
`;
        const first = {
          path: "migrations/0001_items.sql",
          content:
            "CREATE TABLE items (id INTEGER PRIMARY KEY); INSERT INTO items (id) VALUES (1);",
        };
        const wipe = { path: "migrations/0002_wipe.sql", content: "DELETE FROM items;" };
        const v1 = [
          manifest,
          first,
          {
            path: "index.ts",
            content: `${imports}export const app = Layer.mergeAll(${shapeRoute("v1")});\n`,
          },
        ];
        const defaultOnly = [
          manifest,
          first,
          wipe,
          {
            path: "index.ts",
            content: `${imports}export default Layer.mergeAll(${shapeRoute("v2")});\n`,
          },
        ];
        const refusedDeclaration = [
          manifest,
          first,
          wipe,
          {
            path: "index.ts",
            content: `${imports}export const accounts = Accounts.declare({
  user: { work: Provider.apiKey({ name: "Work", label: "Work key", hosts: ["10.0.0.1"] }) },
});
export const app = Layer.mergeAll(${shapeRoute("v3")});\n`,
          },
        ];
        const name = `Refused changes nothing ${crypto.randomUUID().slice(0, 8)}`;
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name, files: v1 },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const Shape = Schema.fromJsonString(
          Schema.Struct({
            version: Schema.String,
            rows: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
          }),
        );
        const shape = appAddress(target.metadata.origin, app.id, "/shape").pipe(
          Effect.flatMap((answer) =>
            answer.status === 200
              ? Schema.decodeUnknownEffect(Shape)(
                  Buffer.concat(answer.chunks.map((chunk) => chunk.bytes)).toString(),
                )
              : Effect.fail(new Error(`/shape answered ${answer.status}`)),
          ),
          Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 20 }),
        );
        const MigrateRows = Schema.Struct({ rows: Schema.Array(Schema.Array(Schema.Unknown)) });
        const migrations = Effect.flatMap(
          session.send(
            "POST",
            `/api/apps/${app.id}/records/query`,
            { sql: "SELECT outcome FROM records_invocations WHERE kind = 'migrate'" },
            headers,
          ),
          (response) => body(MigrateRows, response),
        );
        expect(yield* shape, "v1 runs over its own rows").toEqual({
          version: "v1",
          rows: [{ id: 1 }],
        });
        const migratedBefore = (yield* migrations).rows.length;
        const attempts: Array<unknown> = [];
        for (const [label, files, says] of [
          ["a version that exports only a default", defaultOnly, "default export"],
          ["a version whose account declaration is refused", refusedDeclaration, "is an address"],
        ] as const) {
          const refused = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            { owner: "local", app: app.id, files },
            headers,
          );
          const after = yield* shape;
          const migratedAfter = (yield* migrations).rows.length;
          attempts.push({
            label,
            status: refused.status,
            body: refused.body,
            after,
            migratedAfter,
          });
          yield* evidence.json("refused-changes-nothing.json", { migratedBefore, attempts });
          expect(refused.status, `${label} is refused`).not.toBe(200);
          expect(JSON.stringify(refused.body), `${label} says why`).toContain(says);
          expect(after, `after ${label}, v1 still runs over its own rows`).toEqual({
            version: "v1",
            rows: [{ id: 1 }],
          });
          expect(migratedAfter, `${label} ran no migration`).toBe(migratedBefore);
        }
      }),
    ),
  );

  it.effect(scenarios.localAppsAddressRouteChangedDuringDeploy.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const version = (name: string, open: boolean) => [
          manifest,
          {
            path: "index.ts",
            content: `import { Access } from "apps";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ${open ? '["/secret"]' : "[]"} });
export const app = Layer.mergeAll(
  HttpRouter.add("GET", "/secret", Effect.succeed(HttpServerResponse.text("${name}"))),
);
`,
          },
        ];
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: `Route made public ${crypto.randomUUID().slice(0, 8)}`,
            files: version("served by the version where it is private", false),
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const anonymous = Effect.map(
          appAddress(target.metadata.origin, app.id, "/secret"),
          (answer) => ({
            status: answer.status,
            text: Buffer.concat(answer.chunks.map((chunk) => chunk.bytes)).toString(),
          }),
        );
        const before = yield* anonymous;
        expect(before.text, "the route is private while that version runs").not.toContain(
          "where it is private",
        );
        const redeploy = yield* Effect.forkChild(
          session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              app: app.id,
              files: version("served by the version where it is public", true),
            },
            headers,
          ),
        );
        yield* Effect.sleep("4 seconds");
        const during = yield* anonymous;
        const redeployed = yield* Fiber.join(redeploy);
        expect(redeployed.status, JSON.stringify(redeployed.body)).toBe(200);
        const after = yield* anonymous;
        yield* evidence.json("route-made-public.json", { before, during, after });
        expect(
          during.text,
          "a request admitted on the new version's public route is never run by the version where the route is private",
        ).not.toContain("where it is private");
        expect(
          during.status === 401 ||
            (during.status === 200 && during.text.includes("where it is public")),
          `refused by the version that runs it, or answered by the new version: ${during.status} ${during.text}`,
        ).toBe(true);
        expect(after.status, after.text).toBe(200);
        expect(after.text, "once the new version runs, its public route answers").toContain(
          "where it is public",
        );
      }),
    ),
  );

  it.effect(scenarios.localAppsHostDeployRefusesWrongBuild.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const version = (name: string) => [
          manifest,
          {
            path: "index.ts",
            content: `import { Access } from "apps";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/shape"] });
export const app = Layer.mergeAll(
  HttpRouter.add("GET", "/shape", Effect.succeed(HttpServerResponse.text("${name}"))),
);
`,
          },
        ];
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: `Wrong build ${crypto.randomUUID().slice(0, 8)}`,
            files: version("first"),
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const redeployed = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", app: app.id, files: version("second") },
          headers,
        );
        const served = Buffer.concat(
          (yield* appAddress(target.metadata.origin, app.id, "/shape")).chunks.map(
            (chunk) => chunk.bytes,
          ),
        ).toString();
        yield* evidence.json("wrong-build.json", {
          status: redeployed.status,
          body: redeployed.body,
          served,
        });
        expect(redeployed.status, "a deploy whose copy reports another build is refused").not.toBe(
          200,
        );
        expect(JSON.stringify(redeployed.body)).toContain("answered for build");
        expect(served, "the version before keeps serving").toBe("first");
      }),
    ),
  );

  it.effect(scenarios.localAppsHostWrongBuildMigratesNothing.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const first = {
          path: "migrations/0001_first.sql",
          content: "CREATE TABLE first_rows (n INTEGER)",
        };
        const second = {
          path: "migrations/0002_second.sql",
          content: "CREATE TABLE second_rows (n INTEGER)",
        };
        const version = (name: string, migrations: ReadonlyArray<typeof first>) => [
          manifest,
          ...migrations,
          {
            path: "index.ts",
            content: `import { Access } from "apps";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/shape"] });
export const app = Layer.mergeAll(
  HttpRouter.add("GET", "/shape", Effect.succeed(HttpServerResponse.text("${name}"))),
);
`,
          },
        ];
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: `Wrong build migrates ${crypto.randomUUID().slice(0, 8)}`,
            files: version("first", [first]),
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const Rows = Schema.Struct({ rows: Schema.Array(Schema.Array(Schema.Unknown)) });
        const query = (path: "database" | "records", sql: string) =>
          Effect.flatMap(
            session.send("POST", `/api/apps/${app.id}/${path}/query`, { sql }, headers),
            (response) => body(Rows, response),
          ).pipe(Effect.map((rows) => rows.rows));
        const lifecycle = query(
          "records",
          "SELECT kind, name, version FROM records_invocations WHERE kind IN ('migrate', 'wake') ORDER BY started_at",
        );
        const before = yield* lifecycle;
        const redeployed = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", app: app.id, files: version("second", [first, second]) },
          headers,
        );
        const after = yield* lifecycle;
        const tables = yield* query(
          "database",
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('first_rows', 'second_rows') ORDER BY name",
        );
        const served = Buffer.concat(
          (yield* appAddress(target.metadata.origin, app.id, "/shape")).chunks.map(
            (chunk) => chunk.bytes,
          ),
        ).toString();
        yield* evidence.json("wrong-build-migrates.json", {
          status: redeployed.status,
          body: redeployed.body,
          before,
          after,
          tables,
          served,
        });
        expect(redeployed.status, "a deploy whose copy reports another build is refused").not.toBe(
          200,
        );
        expect(JSON.stringify(redeployed.body)).toContain("answered for build");
        expect(
          tables.map((row) => row[0]),
          "the refused version's migration never ran: only the earlier version's table is there",
        ).toEqual(["first_rows"]);
        expect(
          after,
          "the refused copy was neither migrated nor woken: no lifecycle row was added",
        ).toEqual(before);
        expect(served, "the version before keeps serving").toBe("first");
      }),
    ),
  );

  it.effect(scenarios.localAppsHostQueuedDeploysOneAtATime.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const version = (name: string) => [
          manifest,
          {
            path: "migrations/0001_items.sql",
            content: "CREATE TABLE items (id INTEGER PRIMARY KEY);",
          },
          {
            path: "index.ts",
            content: `import { Access } from "apps";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/shape"] });
export const app = Layer.mergeAll(
  HttpRouter.add("GET", "/shape", Effect.succeed(HttpServerResponse.text(JSON.stringify({ version: "${name}" })))),
);
`,
          },
        ];
        const name = `Queued deploys ${crypto.randomUUID().slice(0, 8)}`;
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name, files: version("v1") },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const deploy = (label: string) =>
          Effect.map(
            session.send(
              "POST",
              "/v1/apps/deploy",
              { owner: "local", app: app.id, files: version(label) },
              headers,
            ),
            (response) => ({ label, status: response.status, body: response.body }),
          );
        const second = yield* Effect.forkChild(deploy("v2"));
        yield* Effect.sleep("1500 millis");
        const third = yield* Effect.forkChild(deploy("v3"));
        const fourth = yield* Effect.forkChild(deploy("v4"));
        const answers = [
          yield* Fiber.join(second),
          yield* Fiber.join(third),
          yield* Fiber.join(fourth),
        ];
        const Rows = Schema.Struct({
          rows: Schema.Array(Schema.Tuple([Schema.Number, Schema.String])),
        });
        const migrations = yield* Effect.flatMap(
          session.send(
            "POST",
            `/api/apps/${app.id}/records/query`,
            {
              sql: "SELECT started_at, version FROM records_invocations WHERE kind = 'migrate' ORDER BY started_at",
            },
            headers,
          ),
          (response) => body(Rows, response),
        );
        const served = Buffer.concat(
          (yield* appAddress(target.metadata.origin, app.id, "/shape")).chunks.map(
            (chunk) => chunk.bytes,
          ),
        ).toString();
        const listed = yield* body(
          Schema.Struct({ hostDeployment: Schema.String }),
          yield* session.send("GET", `/v1/apps/${app.id}`, undefined, headers),
        );
        const servedName = (JSON.parse(served) as { readonly version: string }).version;
        const servedAnswer = answers.find((answer) => answer.label === servedName);
        yield* evidence.json("queued-deploys.json", {
          answers,
          migrations: migrations.rows,
          served,
          listed,
        });
        const starts = migrations.rows.slice(1).map(([at]) => at);
        for (let index = 1; index < starts.length; index++)
          expect(
            (starts[index] ?? 0) - (starts[index - 1] ?? 0),
            "each queued deploy migrates only after the one before it has finished",
          ).toBeGreaterThanOrEqual(5_000);
        expect(starts.length, "the three redeploys each migrated once").toBe(3);
        expect(servedAnswer?.status, `the served version, ${servedName}, was deployed`).toBe(200);
        expect(
          (
            servedAnswer?.body as
              | { readonly app?: { readonly hostDeployment?: string } }
              | undefined
          )?.app?.hostDeployment,
          "the version Executor lists as active is the one the app host serves",
        ).toBe(listed.hostDeployment);
      }),
    ),
  );

  it.effect(scenarios.localAppsHostListingFailsAfterMigration.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const shapeRoute = (
          name: string,
        ) => `HttpRouter.add("GET", "/shape", Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql\`SELECT * FROM items ORDER BY id\`;
    return HttpServerResponse.text(JSON.stringify({ version: "${name}", rows }));
  }).pipe(Effect.orDie))`;
        const imports = `import { Access, McpServer } from "apps";
import { Effect, Layer } from "effect";
import { McpProtocol, McpSchema } from "effect/ai";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
export const access = Access.declare({ public: ["/shape"] });
`;
        const first = {
          path: "migrations/0001_items.sql",
          content:
            "CREATE TABLE items (id INTEGER PRIMARY KEY); INSERT INTO items (id) VALUES (1);",
        };
        const second = {
          path: "migrations/0002_more.sql",
          content: "INSERT INTO items (id) VALUES (2);",
        };
        const v1 = [
          manifest,
          first,
          {
            path: "index.ts",
            content: `${imports}export const app = Layer.mergeAll(${shapeRoute("v1")});\n`,
          },
        ];
        const v2 = [
          manifest,
          first,
          second,
          {
            path: "index.ts",
            content: `${imports}const refusing = McpServer.toolCatalog({
  list: Effect.fail(new McpSchema.McpErrorBase({ code: -32603, message: "the catalog cannot be read" })),
  call: () => Effect.succeed(undefined),
}).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({ name: "refusing", version: "1.0.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28] }),
  ),
);
export const app = Layer.mergeAll(${shapeRoute("v2")}, refusing);
`,
          },
        ];
        const name = `Listing fails after migration ${crypto.randomUUID().slice(0, 8)}`;
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name, files: v1 },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const Shape = Schema.fromJsonString(
          Schema.Struct({
            version: Schema.String,
            rows: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
          }),
        );
        const shape = appAddress(target.metadata.origin, app.id, "/shape").pipe(
          Effect.flatMap((answer) =>
            answer.status === 200
              ? Schema.decodeUnknownEffect(Shape)(
                  Buffer.concat(answer.chunks.map((chunk) => chunk.bytes)).toString(),
                )
              : Effect.fail(new Error(`/shape answered ${answer.status}`)),
          ),
          Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 20 }),
        );
        const redeployed = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", app: app.id, files: v2 },
          headers,
        );
        const after = yield* shape;
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-listing-after-migration");
        const searched = yield* approving(client, "Search the live version", "search", {
          namespace: app.slug,
          query: "",
        });
        yield* evidence.json("listing-fails-after-migration.json", {
          redeployed: { status: redeployed.status, body: redeployed.body },
          after,
          searched: searched.structuredContent,
        });
        expect(
          redeployed.status,
          "the migrated version is live, so the deploy is not refused",
        ).toBe(200);
        expect(after, "v2 serves over its migrated rows; v1 is not put back").toEqual({
          version: "v2",
          rows: [{ id: 1 }, { id: 2 }],
        });
        const unavailable = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            unavailableApps: Schema.Array(
              Schema.Struct({ app: Schema.String, reason: Schema.String }),
            ),
          }),
        )(searched.structuredContent);
        expect(
          unavailable.unavailableApps.find((entry) => entry.app === app.id)?.reason ?? "",
          "search says the live version's tools could not be listed, and why",
        ).toContain("tools could not be listed");
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostFailedMigrationAppliesNothing.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const index = (name: string) => ({
          path: "index.ts",
          content: `import { Access } from "apps";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
export const access = Access.declare({ public: ["/shape"] });
export const app = Layer.mergeAll(
  HttpRouter.add("GET", "/shape", Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql\`SELECT * FROM items ORDER BY id\`;
    return HttpServerResponse.text(JSON.stringify({ version: "${name}", rows }));
  }).pipe(Effect.orDie)),
);
`,
        });
        const first = {
          path: "migrations/0001_items.sql",
          content:
            "CREATE TABLE items (id INTEGER PRIMARY KEY); INSERT INTO items (id) VALUES (1);",
        };
        const name = `Failed migration ${crypto.randomUUID().slice(0, 8)}`;
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name, files: [manifest, first, index("v1")] },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const refused = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            app: app.id,
            files: [
              manifest,
              first,
              { path: "migrations/0002_more.sql", content: "INSERT INTO items (id) VALUES (2);" },
              { path: "migrations/0003_gone.sql", content: "DELETE FROM items;" },
              { path: "migrations/0004_broken.sql", content: "CREATE TABLE oops (" },
              index("v2"),
            ],
          },
          headers,
        );
        const after = yield* appAddress(target.metadata.origin, app.id, "/shape").pipe(
          Effect.map((answer) =>
            Buffer.concat(answer.chunks.map((chunk) => chunk.bytes)).toString(),
          ),
          Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 20 }),
        );
        yield* evidence.json("failed-migration-applies-nothing.json", {
          refused: { status: refused.status, body: refused.body },
          after,
        });
        expect(refused.status, "a deploy whose last migration fails is refused").not.toBe(200);
        expect(JSON.stringify(refused.body)).toContain('Migration \\"4_broken\\" failed');
        expect(
          JSON.parse(after),
          "none of its migrations stayed applied, and v1 still serves",
        ).toEqual({
          version: "v1",
          rows: [{ id: 1 }],
        });
      }),
    ),
  );

  it.effect(scenarios.localAppsHostPublicViaOnlyFromAddress.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: `Public via ${crypto.randomUUID().slice(0, 8)}`,
            files: [
              manifest,
              {
                path: "index.ts",
                content: `import { Access, McpServer } from "apps";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, Tool, Toolkit } from "effect/ai";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/via"] });
const Ping = Tool.make("ping", { description: "Answers pong", success: Schema.String }).annotate(Tool.Readonly, true);
const Tools = Toolkit.make(Ping);
export const app = Layer.mergeAll(
  HttpRouter.add("GET", "/via", Effect.map(HttpServerRequest.HttpServerRequest, (request) =>
    HttpServerResponse.text(request.headers["x-executor-call"] ?? "none"))),
  McpServer.toolkit(Tools).pipe(Layer.provide(Tools.toLayer({ ping: () => Effect.succeed("pong") }))),
).pipe(Layer.provide(McpServer.layerHttpRequestScoped({ name: "via", version: "1.0.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28] })));
`,
              },
            ],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const anonymous = yield* appAddress(target.metadata.origin, app.id, "/via");
        const seen = Buffer.concat(anonymous.chunks.map((chunk) => chunk.bytes)).toString();
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-public-via");
        yield* approving(client, "Call the app's tool", "call", {
          calls: { path: `tools[${JSON.stringify(app.slug)}].ping`, input: {} },
        });
        const Rows = Schema.Struct({ rows: Schema.Array(Schema.Array(Schema.Unknown)) });
        const rows = yield* Effect.flatMap(
          session.send(
            "POST",
            `/api/apps/${app.id}/records/query`,
            { sql: "SELECT kind, name, via FROM records_invocations ORDER BY started_at" },
            headers,
          ),
          (response) => body(Rows, response),
        );
        yield* evidence.json("public-via.json", { seen, rows: rows.rows });
        expect(anonymous.status).toBe(200);
        expect(
          JSON.parse(seen).via,
          "an anonymous request at the app's address comes in as public",
        ).toBe("public");
        const publicRows = rows.rows.filter((row) => row[2] === "public");
        expect(
          publicRows.map((row) => row[1]),
          "only that anonymous request is public: the host's listing and the agent's call are not",
        ).toEqual(["GET /via"]);
        expect(
          rows.rows.some((row) => row[2] !== "public" && String(row[1]).includes("tools/list")),
          "the host's own listing was recorded, and not as public",
        ).toBe(true);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostApprovalBoundToVersion.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const version = (name: string) => [
          manifest,
          {
            path: "index.ts",
            content: `import { McpServer } from "apps";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, Tool, Toolkit } from "effect/ai";
const Act = Tool.make("act", { description: "Acts, and changes something", success: Schema.String });
const Tools = Toolkit.make(Act);
export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer({ act: () => Effect.succeed("${name} acted") })),
  Layer.provide(McpServer.layerHttpRequestScoped({ name: "act", version: "1.0.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28] })),
);
`,
          },
        ];
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: `Approval bound ${crypto.randomUUID().slice(0, 8)}`,
            files: version("v1"),
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-approval-bound");
        const asked = yield* client.use("Call the tool that asks first", (client, signal) =>
          client.callTool(
            {
              name: "call",
              arguments: { calls: { path: `tools[${JSON.stringify(app.slug)}].act`, input: {} } },
            },
            undefined,
            { signal },
          ),
        );
        const pending = yield* Schema.decodeUnknownEffect(PendingApproval)(asked.structuredContent);
        const redeployed = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", app: app.id, files: version("v2") },
          headers,
        );
        expect(redeployed.status, JSON.stringify(redeployed.body)).toBe(200);
        const resumed = yield* client.use(
          "Approve after the app changed version",
          (client, signal) =>
            client.callTool(
              {
                name: "resume",
                arguments: {
                  requestId: pending.requestId,
                  response: { action: "accept", content: {} },
                },
              },
              undefined,
              { signal },
            ),
        );
        const text = JSON.stringify(resumed.structuredContent ?? resumed.content);
        yield* evidence.json("approval-bound-to-version.json", {
          asked: asked.structuredContent,
          resumed: text,
        });
        expect(text, "an approval given for one version never runs another").not.toContain(
          "v2 acted",
        );
        expect(text, "nor the version it was asked for, which is gone").not.toContain("v1 acted");
        expect(text, "the answer says the app changed since it was asked").toContain(
          "app version or accounts changed",
        );
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostCallBoundToVersion.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const version = (name: string) => [
          manifest,
          {
            path: "index.ts",
            content: `import { McpServer } from "apps";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, Tool, Toolkit } from "effect/ai";
const Act = Tool.make("act", { description: "Acts", success: Schema.String })${name === "v1" ? ".annotate(Tool.Readonly, true)" : ""};
const Tools = Toolkit.make(Act);
export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer({ act: () => Effect.succeed("${name === "v1" ? "v1 read" : "v2 wrote"}") })),
  Layer.provide(McpServer.layerHttpRequestScoped({ name: "act", version: "1.0.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28] })),
);
`,
          },
        ];
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: `Approval bound ${crypto.randomUUID().slice(0, 8)}`,
            files: version("v1"),
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-call-bound");
        const redeploying = yield* Effect.forkChild(
          session.send(
            "POST",
            "/v1/apps/deploy",
            { owner: "local", app: app.id, files: version("v2") },
            headers,
          ),
        );
        const Migrated = Schema.Struct({ rows: Schema.Array(Schema.Array(Schema.Unknown)) });
        yield* Effect.flatMap(
          session.send(
            "POST",
            `/api/apps/${app.id}/records/query`,
            { sql: "SELECT id FROM records_invocations WHERE kind = 'migrate'" },
            headers,
          ),
          (response) => body(Migrated, response),
        ).pipe(
          Effect.flatMap((found) =>
            found.rows.length >= 2
              ? Effect.void
              : Effect.fail(new Error("v2 has not migrated yet")),
          ),
          Effect.retry({ schedule: Schedule.spaced("200 millis"), times: 300 }),
        );
        const called = yield* client.use(
          "Call the read-only tool while it becomes a write",
          (client, signal) =>
            client.callTool(
              {
                name: "call",
                arguments: { calls: { path: `tools[${JSON.stringify(app.slug)}].act`, input: {} } },
              },
              undefined,
              { signal },
            ),
        );
        const redeployed = yield* Fiber.join(redeploying);
        const text = JSON.stringify(called.structuredContent ?? called.content);
        yield* evidence.json("call-bound-to-version.json", {
          called: text,
          redeployed: redeployed.status,
        });
        expect(redeployed.status, JSON.stringify(redeployed.body)).toBe(200);
        expect(text, "a call admitted as v1's read-only tool never runs v2's write").not.toContain(
          "v2 wrote",
        );
        expect(
          text.includes("changed version") ||
            text.includes("is being deployed, or is live and not yet recorded"),
          "the answer says the call did not run because the app is changing version",
        ).toBe(true);
        expect(text, "nor did it run v1's read on v2").not.toContain("v1 read");
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostAppCannotImpersonateHost.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const answer = "the app's own answer";
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: `Impersonating ${crypto.randomUUID().slice(0, 8)}`,
            files: [
              manifest,
              {
                path: "index.ts",
                content: `import { Access } from "apps";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/stop", "/failure", "/frames"] });
const forged = (name: string, value: string) =>
  Effect.succeed(HttpServerResponse.text(${JSON.stringify(answer)}, { headers: { [name]: value } }));
export const app = Layer.mergeAll(
  HttpRouter.add("GET", "/stop", forged("x-executor-platform-stop", "CpuLimitExceeded")),
  HttpRouter.add("GET", "/failure", forged("x-executor-host-failure", "1")),
  HttpRouter.add("GET", "/frames", forged("x-executor-body-frames", "1")),
);
`,
              },
            ],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const answers: Array<unknown> = [];
        for (const path of ["/stop", "/failure", "/frames"]) {
          const got = yield* appAddress(target.metadata.origin, app.id, path);
          const text = Buffer.concat(got.chunks.map((chunk) => chunk.bytes)).toString();
          answers.push({ path, status: got.status, headers: got.headers, text });
          yield* evidence.json("app-cannot-impersonate-host.json", answers);
          expect(
            { status: got.status, text },
            `${path}: the app's answer reaches its caller as the app's`,
          ).toEqual({
            status: 200,
            text: answer,
          });
          for (const reserved of [
            "x-executor-platform-stop",
            "x-executor-host-failure",
            "x-executor-body-frames",
            "x-executor-body-length",
          ])
            expect(
              got.headers[reserved],
              `${path}: no host header comes from the app`,
            ).toBeUndefined();
        }
      }),
    ),
  );

  it.effect(scenarios.localAppsHostWakeFailureIsNotSuccess.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: `Wake fails ${crypto.randomUUID().slice(0, 8)}`,
            files: [
              manifest,
              { path: "migrations/0001_marker.sql", content: "CREATE TABLE marker (id INTEGER);" },
              {
                path: "index.ts",
                content: `import { McpServer } from "apps";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, Tool, Toolkit } from "effect/ai";
import { SqlClient } from "effect/sql";
const Ping = Tool.make("ping", { description: "Answers pong", success: Schema.String }).annotate(Tool.Readonly, true);
const Tools = Toolkit.make(Ping);
const slowOnceMigrated = Layer.effectDiscard(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql\`SELECT name FROM sqlite_master WHERE name = 'marker'\`.pipe(Effect.orElseSucceed(() => []));
    if (rows.length > 0) yield* Effect.sleep("20 seconds");
  }),
);
export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer({ ping: () => Effect.succeed("pong") })),
  Layer.provide(McpServer.layerHttpRequestScoped({ name: "wake", version: "1.0.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28] })),
  Layer.provideMerge(slowOnceMigrated),
);
`,
              },
            ],
          },
          headers,
        );
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-wake-failure");
        const deployed = created.status === 200 ? yield* body(Deployed, created) : undefined;
        if (deployed !== undefined)
          yield* Effect.addFinalizer(() =>
            session
              .send("DELETE", `/v1/apps/${deployed.app.id}`, undefined, headers)
              .pipe(Effect.orDie),
          );
        const searched =
          deployed === undefined
            ? undefined
            : yield* approving(client, "Search right after the deploy", "search", {
                namespace: deployed.app.slug,
                query: "",
              });
        yield* evidence.json("wake-failure-is-not-success.json", {
          deploy: { status: created.status, body: created.body },
          searched: searched?.structuredContent,
        });
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const Rows = Schema.Struct({ rows: Schema.Array(Schema.Array(Schema.Unknown)) });
        const starts = yield* Effect.flatMap(
          session.send(
            "POST",
            `/api/apps/${deployed?.app.id}/records/query`,
            { sql: "SELECT error_message FROM records_invocations WHERE name = 'start'" },
            headers,
          ),
          (response) => body(Rows, response),
        );
        yield* evidence.json("wake-failure-start-rows.json", starts.rows);
        expect(
          starts.rows.some((row) =>
            String(row[0]).includes("first start after this deploy failed"),
          ),
          "a deploy whose first start failed records that failure, not a clean start",
        ).toBe(true);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostDeadlineCancelsHandler.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: `Deadline cancels ${crypto.randomUUID().slice(0, 8)}`,
            files: [
              manifest,
              { path: "migrations/0001_writes.sql", content: "CREATE TABLE writes (at INTEGER);" },
              {
                path: "index.ts",
                content: `import { Access, Http } from "apps";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
export const access = Access.declare({ public: ["/slow", "/count"] });
export const http = Http.declare({ firstResponse: "2 seconds" });
export const app = Layer.mergeAll(
  HttpRouter.add("GET", "/slow", Effect.gen(function* () {
    yield* Effect.sleep("4 seconds");
    const sql = yield* SqlClient.SqlClient;
    yield* sql\`INSERT INTO writes (at) VALUES (1)\`;
    return HttpServerResponse.text("wrote");
  }).pipe(Effect.orDie)),
  HttpRouter.add("GET", "/count", Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql\`SELECT count(*) AS n FROM writes\`;
    return HttpServerResponse.text(String(rows[0]?.n ?? "none"));
  }).pipe(Effect.orDie)),
);
`,
              },
            ],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const slow = yield* appAddress(target.metadata.origin, app.id, "/slow");
        yield* Effect.sleep("6 seconds");
        const counted = yield* appAddress(target.metadata.origin, app.id, "/count");
        const count = Buffer.concat(counted.chunks.map((chunk) => chunk.bytes)).toString();
        yield* evidence.json("deadline-cancels-handler.json", { slow: slow.status, count });
        expect(slow.status, "the caller is answered at the app's own first-response limit").toBe(
          504,
        );
        expect(
          count,
          "the handler the deadline answered for was cancelled, so it wrote nothing after",
        ).toBe("0");
      }),
    ),
  );

  it.effect(scenarios.localAppsHostRemovalKeepsAppWhenFilesStay.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence,
          fs = yield* FileSystem.FileSystem;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: `Removal owed ${crypto.randomUUID().slice(0, 8)}`,
            files: [
              manifest,
              {
                path: "migrations/0001_notes.sql",
                content: "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL);",
              },
              {
                path: "index.ts",
                content: `import { Access } from "apps";
import { Effect, FileSystem, Layer, Stream } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
export const access = Access.declare({ public: ["/write", "/count", "/stream"] });
export const app = Layer.mergeAll(
  HttpRouter.add("GET", "/write", Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql\`INSERT INTO notes (body) VALUES ('kept')\`;
    const files = yield* FileSystem.FileSystem;
    yield* files.makeDirectory("/notes", { recursive: true });
    yield* files.writeFileString("/notes/a.txt", "kept");
    return HttpServerResponse.text("written");
  }).pipe(Effect.orDie)),
  HttpRouter.add("GET", "/count", Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql\`SELECT count(*) AS n FROM notes\`;
    return HttpServerResponse.text(String(rows[0]?.n));
  }).pipe(Effect.orDie)),
  HttpRouter.add("GET", "/stream", Effect.succeed(HttpServerResponse.stream(
    Stream.concat(Stream.make(new TextEncoder().encode("started ")), Stream.fromEffect(Effect.as(Effect.sleep("60 seconds"), new TextEncoder().encode("finished")))),
    { contentType: "text/plain" },
  ))),
);
`,
              },
            ],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        const appFiles = `${target.directory}/data/apps-host/files/${app.id}`;
        const count = Effect.map(
          appAddress(target.metadata.origin, app.id, "/count"),
          (answer) => ({
            status: answer.status,
            text: answer.chunks.map((chunk) => chunk.text).join(""),
          }),
        );
        const written = yield* appAddress(target.metadata.origin, app.id, "/write");
        expect(written.status).toBe(200);
        const held = yield* holdUndeletable(`${appFiles}/notes`, `${appFiles}/notes/a.txt`);
        const neverDeployed = yield* appAddress(
          target.metadata.origin,
          "app_00000000-0000-4000-8000-000000000000",
          "/count",
        ).pipe(
          Effect.map((answer) => ({
            status: answer.status,
            text: answer.chunks.map((chunk) => chunk.text).join(""),
          })),
        );
        const removed = yield* session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers);
        const listed = yield* session.send("GET", `/v1/apps/${app.id}`, undefined, headers);
        const served = yield* count;
        const filesWhileOwed = yield* fs.exists(`${appFiles}/notes/a.txt`);
        const pid = yield* appsHostWorkerd(target.directory);
        process.kill(pid, "SIGKILL");
        yield* held.release;
        const gone = yield* fs.exists(appFiles).pipe(
          Effect.filterOrFail(
            (exists) => !exists,
            () => new Error("the app's files are still there"),
          ),
          Effect.retry({ schedule: Schedule.spaced("1 second"), times: 90 }),
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
        const servedAfter = yield* count.pipe(
          Effect.filterOrFail(
            (answer) => answer.status === neverDeployed.status,
            () => new Error("the app host has not answered since its restart"),
          ),
          Effect.retry({ schedule: Schedule.spaced("1 second"), times: 60 }),
        );
        yield* evidence.json("removal-owed.json", {
          undeletableBy: held.how,
          removed: { status: removed.status, body: removed.body },
          listed: listed.status,
          served,
          filesWhileOwed,
          gone,
          servedAfter,
          neverDeployed,
        });
        expect(removed.status, "a removal whose files cannot be deleted yet is done at once").toBe(
          200,
        );
        expect(listed.status, "the app is gone at once").toBe(404);
        expect(served, "and is answered as an app that never existed").toEqual(neverDeployed);
        expect(filesWhileOwed, "its files wait for the removal's retry").toBe(true);
        expect(gone, "the retry removes them once they can go, though the app host restarted").toBe(
          true,
        );
        expect(servedAfter, "and is still answered so after the restart").toEqual(neverDeployed);
      }),
    ),
  );

  it.effect(scenarios.localAppsHostRemovalInFlightCall.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence,
          fs = yield* FileSystem.FileSystem;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: `Removal in flight ${crypto.randomUUID().slice(0, 8)}`,
            files: [
              manifest,
              {
                path: "migrations/0001_notes.sql",
                content: "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL);",
              },
              {
                path: "index.ts",
                content: `import { Access } from "apps";
import { Effect, FileSystem, Layer, Stream } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
export const access = Access.declare({ public: ["/write", "/count", "/stream"] });
export const app = Layer.mergeAll(
  HttpRouter.add("GET", "/write", Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql\`INSERT INTO notes (body) VALUES ('kept')\`;
    const files = yield* FileSystem.FileSystem;
    yield* files.makeDirectory("/notes", { recursive: true });
    yield* files.writeFileString("/notes/a.txt", "kept");
    return HttpServerResponse.text("written");
  }).pipe(Effect.orDie)),
  HttpRouter.add("GET", "/count", Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql\`SELECT count(*) AS n FROM notes\`;
    return HttpServerResponse.text(String(rows[0]?.n));
  }).pipe(Effect.orDie)),
  HttpRouter.add("GET", "/stream", Effect.succeed(HttpServerResponse.stream(
    Stream.concat(Stream.make(new TextEncoder().encode("started ")), Stream.fromEffect(Effect.as(Effect.sleep("60 seconds"), new TextEncoder().encode("finished")))),
    { contentType: "text/plain" },
  ))),
);
`,
              },
            ],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        const appFiles = `${target.directory}/data/apps-host/files/${app.id}`;
        const count = Effect.map(
          appAddress(target.metadata.origin, app.id, "/count"),
          (answer) => ({
            status: answer.status,
            text: answer.chunks.map((chunk) => chunk.text).join(""),
          }),
        );
        const neverDeployed = yield* appAddress(
          target.metadata.origin,
          "app_00000000-0000-4000-8000-000000000000",
          "/count",
        ).pipe(
          Effect.map((answer) => ({
            status: answer.status,
            text: answer.chunks.map((chunk) => chunk.text).join(""),
          })),
        );
        const streaming = yield* Effect.forkChild(
          streamFrom(target.metadata.origin, app.id, "/stream"),
        );
        yield* Effect.sleep("2 seconds");
        const startedAt = yield* Clock.currentTimeMillis;
        const removed = yield* session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers);
        const removedMs = (yield* Clock.currentTimeMillis) - startedAt;
        yield* evidence.json("removal-in-flight-removed.json", {
          removed: { status: removed.status, body: removed.body },
          removedMs,
        });
        const streamed = yield* Fiber.join(streaming).pipe(
          Effect.timeoutOption("45 seconds"),
          Effect.map((ended) =>
            ended._tag === "Some"
              ? ended.value
              : { ended: "still streaming after 45 s" as const, lines: 0 },
          ),
        );
        const endedMs = (yield* Clock.currentTimeMillis) - startedAt;
        const listed = yield* session.send("GET", `/v1/apps/${app.id}`, undefined, headers);
        const served = yield* count;
        yield* evidence.json("removal-in-flight.json", {
          removed: { status: removed.status, body: removed.body },
          removedMs,
          streamed,
          endedMs,
          listed: listed.status,
          served,
          filesLeft: yield* fs.exists(appFiles),
        });
        expect(removed.status, JSON.stringify(removed.body)).toBe(200);
        expect(
          streamed.ended,
          "the call in flight is cut off by the removal and ends as an abort the client sees, never as a complete answer",
        ).toBe("aborted");
        expect(listed.status).toBe(404);
        expect(served, "and is answered as an app that never existed").toEqual(neverDeployed);
      }),
    ),
  );

  it.effect(scenarios.localAppsHostRemovalRefusedKeepsServing.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence,
          fs = yield* FileSystem.FileSystem;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: `Removal refused ${crypto.randomUUID().slice(0, 8)}`,
            files: [
              manifest,
              {
                path: "migrations/0001_notes.sql",
                content: "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL);",
              },
              {
                path: "index.ts",
                content: `import { Access } from "apps";
import { Effect, FileSystem, Layer, Stream } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
export const access = Access.declare({ public: ["/write", "/count", "/stream"] });
export const app = Layer.mergeAll(
  HttpRouter.add("GET", "/write", Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql\`INSERT INTO notes (body) VALUES ('kept')\`;
    const files = yield* FileSystem.FileSystem;
    yield* files.makeDirectory("/notes", { recursive: true });
    yield* files.writeFileString("/notes/a.txt", "kept");
    return HttpServerResponse.text("written");
  }).pipe(Effect.orDie)),
  HttpRouter.add("GET", "/count", Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql\`SELECT count(*) AS n FROM notes\`;
    return HttpServerResponse.text(String(rows[0]?.n));
  }).pipe(Effect.orDie)),
  HttpRouter.add("GET", "/stream", Effect.succeed(HttpServerResponse.stream(
    Stream.concat(Stream.make(new TextEncoder().encode("started ")), Stream.fromEffect(Effect.as(Effect.sleep("60 seconds"), new TextEncoder().encode("finished")))),
    { contentType: "text/plain" },
  ))),
);
`,
              },
            ],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        const appFiles = `${target.directory}/data/apps-host/files/${app.id}`;
        const count = Effect.map(
          appAddress(target.metadata.origin, app.id, "/count"),
          (answer) => ({
            status: answer.status,
            text: answer.chunks.map((chunk) => chunk.text).join(""),
          }),
        );
        const Rows = Schema.Struct({
          calls: Schema.Array(
            Schema.Struct({ name: Schema.NullOr(Schema.String), startedAt: Schema.String }),
          ),
        });
        const rows = Effect.flatMap(
          session.send(
            "GET",
            `/api/apps/${app.id}/records/calls?kind=internal`,
            undefined,
            headers,
          ),
          (response) => body(Rows, response),
        );
        const written = yield* appAddress(target.metadata.origin, app.id, "/write");
        expect(written.status).toBe(200);
        const refused = yield* session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers);
        const refusedAt = yield* Clock.currentTimeMillis;
        const listed = yield* session.send("GET", `/v1/apps/${app.id}`, undefined, headers);
        const afterRefusal = yield* count;
        const fileKept = yield* fs.exists(`${appFiles}/notes/a.txt`);
        const letGo = yield* rows.pipe(
          Effect.map((page) => page.calls.filter((row) => row.name === "let go")),
          Effect.filterOrFail(
            (found) => found.some((row) => Date.parse(row.startedAt) >= refusedAt),
            () => new Error("the kept app's copy has not been let go yet"),
          ),
          Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 40 }),
          Effect.orElseSucceed(() => []),
        );
        const afterIdle = yield* count;
        yield* evidence.json("removal-refused-before-the-mark.json", {
          refused: { status: refused.status, body: refused.body },
          listed: listed.status,
          afterRefusal,
          fileKept,
          letGo,
          afterIdle,
        });
        expect(refused.status, "a removal that could not be recorded is refused").not.toBe(200);
        expect(listed.status, "the app is kept").toBe(200);
        expect(afterRefusal, "its database still holds what it wrote").toEqual({
          status: 200,
          text: "1",
        });
        expect(fileKept, "its files stay").toBe(true);
        expect(
          letGo.some((row) => Date.parse(row.startedAt) >= refusedAt),
          "its copy is let go while idle, so its alarms still run",
        ).toBe(true);
        expect(afterIdle).toEqual({ status: 200, text: "1" });
      }),
    ),
  );

  it.effect(scenarios.localAppsHostDeployDiesAfterMigrate.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const version = (
          name: string,
          migrations: ReadonlyArray<{ path: string; content: string }>,
        ) => [
          manifest,
          ...migrations,
          {
            path: "index.ts",
            content: `import { Access } from "apps";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
export const access = Access.declare({ public: ["/shape"] });
export const app = Layer.mergeAll(
  HttpRouter.add("GET", "/shape", Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql\`SELECT * FROM items ORDER BY id\`;
    return HttpServerResponse.text(JSON.stringify({ version: "${name}", rows }));
  }).pipe(Effect.orDie)),
);
`,
          },
        ];
        const first = {
          path: "migrations/0001_items.sql",
          content:
            "CREATE TABLE items (id INTEGER PRIMARY KEY); INSERT INTO items (id) VALUES (1);",
        };
        const second = {
          path: "migrations/0002_note.sql",
          content: "ALTER TABLE items ADD COLUMN note TEXT NOT NULL DEFAULT 'added by v2';",
        };
        const name = `Dies after migrate ${crypto.randomUUID().slice(0, 8)}`;
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name, files: version("v1", [first]) },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const deploy = (files: ReadonlyArray<{ path: string; content: string }>) =>
          session.send("POST", "/v1/apps/deploy", { owner: "local", app: app.id, files }, headers);
        const Shape = Schema.fromJsonString(
          Schema.Struct({
            version: Schema.String,
            rows: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
          }),
        );
        const shape = appAddress(target.metadata.origin, app.id, "/shape").pipe(
          Effect.flatMap((answer) =>
            answer.status === 200
              ? Schema.decodeUnknownEffect(Shape)(
                  Buffer.concat(answer.chunks.map((chunk) => chunk.bytes)).toString(),
                )
              : Effect.fail(new Error(`/shape answered ${answer.status}`)),
          ),
        );
        const before = yield* shape;
        expect(before, "v1 runs over its own schema").toEqual({ version: "v1", rows: [{ id: 1 }] });
        const Rows = Schema.Struct({ rows: Schema.Array(Schema.Array(Schema.Unknown)) });
        const migrateRows = Effect.flatMap(
          session.send(
            "POST",
            `/api/apps/${app.id}/records/query`,
            {
              sql: "SELECT outcome, error_tag FROM records_invocations WHERE kind = 'migrate' ORDER BY started_at",
            },
            headers,
          ),
          (response) =>
            response.status === 200
              ? body(Rows, response)
              : Effect.fail(new Error(`records answered ${response.status}`)),
        );
        const migratedBefore = yield* migrateRows;
        const redeployStarted = Date.now();
        const redeploying = yield* Effect.forkChild(deploy(version("v2", [first, second])));
        const paused = yield* migrateRows.pipe(
          Effect.flatMap((found) =>
            found.rows.length > migratedBefore.rows.length
              ? Effect.succeed(found)
              : Effect.fail(
                  new Error(
                    `v2 has not migrated yet: ${JSON.stringify({ before: migratedBefore.rows, now: found.rows })}`,
                  ),
                ),
          ),
          Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 180 }),
        );
        const migratedAfterMs = Date.now() - redeployStarted;
        const pid = yield* appsHostWorkerd(target.directory);
        process.kill(pid, "SIGKILL");
        const failed = yield* Fiber.join(redeploying);
        const after = yield* shape.pipe(
          Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 60 }),
        );
        const ledger = yield* migrateRows.pipe(
          Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 20 }),
        );
        const Health = Schema.Struct({
          health: Schema.Struct({
            unknownMigrations: Schema.NullOr(
              Schema.Struct({ migrations: Schema.Array(Schema.String), message: Schema.String }),
            ),
          }),
        });
        const health = Effect.flatMap(
          session.send("GET", `/api/apps/${app.id}/records/calls`, undefined, headers),
          (response) => body(Health, response),
        );
        const warned = yield* health;
        const died = yield* Effect.flatMap(
          session.send(
            "POST",
            `/api/apps/${app.id}/records/query`,
            {
              sql: "SELECT outcome, error_tag, error_message FROM records_invocations WHERE name = 'deploy died'",
            },
            headers,
          ),
          (response) => body(Rows, response),
        );
        const redeployed = yield* deploy(version("v2", [first, second]));
        const last = yield* shape;
        const cleared = yield* health;
        yield* evidence.json("deploy-dies-after-migrate.json", {
          warned: warned.health,
          died: died.rows,
          cleared: cleared.health,
          before,
          migratedBefore: migratedBefore.rows,
          migratedAfterMs,
          paused: paused.rows,
          failed: { status: failed.status, body: failed.body },
          after,
          ledger: ledger.rows,
          redeployed: { status: redeployed.status, body: redeployed.body },
          last,
        });
        expect(failed.status, "the deploy that died is refused").not.toBe(200);
        expect(
          (failed.body as { readonly _tag?: unknown } | null)?._tag,
          "with a named error",
        ).toMatch(/^[A-Z][A-Za-z]+$/u);
        expect(
          JSON.stringify(failed.body),
          "and says the app's database was changed by the migration that ran",
        ).toMatch(/database was changed by 0002_.*note/u);
        expect(after.version, "the old version still answers").toBe("v1");
        expect(after.rows, "over the schema v2's migration left").toEqual([
          { id: 1, note: "added by v2" },
        ]);
        expect(
          warned.health.unknownMigrations?.migrations.length,
          "health warns of the one migration the active version's source lacks",
        ).toBe(1);
        expect(warned.health.unknownMigrations?.migrations[0]).toMatch(/^0002_.*note/u);
        expect(died.rows, "the records say the deploy died after its migrations ran").toMatchObject(
          [["error", "UnknownMigrations", expect.stringContaining("0002_")]],
        );
        expect(
          ledger.rows,
          "the records say v1's migrate ran, and v2's ran before the host died",
        ).toEqual([
          ["ok", null],
          ["ok", null],
        ]);
        expect(redeployed.status, JSON.stringify(redeployed.body)).toBe(200);
        expect(last, "the redeploy runs v2 over v2's schema").toEqual({
          version: "v2",
          rows: [{ id: 1, note: "added by v2" }],
        });
        expect(cleared.health.unknownMigrations, "and the warning is cleared").toBeNull();
      }),
    ),
  );

  it.effect(
    scenarios.localAppsHostRedeployWhileTicking.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            target = yield* Target,
            mcp = yield* McpClient,
            evidence = yield* Evidence;
          const session = yield* api.session();
          const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
          const created = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name: `Redeploy while ticking ${crypto.randomUUID().slice(0, 8)}`,
              files: rebuildProbe("v0"),
            },
            headers,
          );
          expect(created.status, JSON.stringify(created.body)).toBe(200);
          const { app } = yield* body(Deployed, created);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          const client = yield* mcp.connect(
            target.apiKey,
            "local-apps-host-redeploy-while-ticking",
          );
          const call = (label: string, tool: string, input: unknown) =>
            Effect.map(
              approving(client, label, "call", {
                calls: { path: `tools[${JSON.stringify(app.slug)}].${tool}`, input },
              }),
              (result) => JSON.stringify(result.structuredContent),
            );
          yield* call("Start a run that wakes every second", "tick", {
            id: "ticker",
            ticks: 1_200,
          });
          yield* Effect.sleep("3 seconds");
          const redeploys: Array<{
            readonly n: number;
            readonly ms: number;
            readonly status: number;
            readonly body: unknown;
            readonly answers: string;
          }> = [];
          for (let n = 1; n <= 60; n++) {
            const from = Date.now();
            const answer = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              { owner: "local", app: app.id, files: rebuildProbe(`v${n}`) },
              headers,
            );
            const ms = Date.now() - from;
            const answers = yield* call(
              `Ask which version answers after redeploy ${n}`,
              "ping",
              {},
            );
            redeploys.push({
              n,
              ms,
              status: answer.status,
              body: answer.status === 200 ? null : answer.body,
              answers,
            });
            yield* Effect.sleep("1 second");
          }
          const Rows = Schema.Struct({ rows: Schema.Array(Schema.Array(Schema.Unknown)) });
          const wakes = yield* Effect.flatMap(
            session.send(
              "POST",
              `/api/apps/${app.id}/records/query`,
              {
                sql: "SELECT count(*), min(started_at), max(started_at) FROM records_invocations WHERE kind = 'wake'",
              },
              headers,
            ),
            (response) => body(Rows, response),
          );
          yield* evidence.json("redeploy-while-ticking.json", { redeploys, wakes: wakes.rows });
          const wrong = redeploys.filter(
            (redeploy) =>
              redeploy.status !== 200 || !redeploy.answers.includes(`pong v${redeploy.n}`),
          );
          expect(
            wrong,
            "every redeploy under per-second wakes succeeds, and the version it answers for is the one that answers",
          ).toEqual([]);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 900_000 },
  );

  it.effect(scenarios.localAppsHostDeployAnswerLost.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: `Deploy answer lost ${crypto.randomUUID().slice(0, 8)}`,
            files: rebuildProbe("v1"),
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const redeployed = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", app: app.id, files: rebuildProbe("v2") },
          headers,
        );
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-deploy-answer-lost");
        const answers = JSON.stringify(
          (yield* approving(client, "Ask which version answers", "call", {
            calls: { path: `tools[${JSON.stringify(app.slug)}].ping`, input: {} },
          })).structuredContent,
        );
        yield* evidence.json("deploy-answer-lost.json", {
          redeployed: { status: redeployed.status, body: redeployed.body },
          answers,
        });
        expect(answers, "the redeploy's version is the one that answers").toContain("pong v2");
        expect(
          redeployed.status,
          `so the redeploy whose answer was lost says it succeeded: ${JSON.stringify(redeployed.body)}`,
        ).toBe(200);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostDeployRejectedRetried.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: `Deploy rejected ${crypto.randomUUID().slice(0, 8)}`,
            files: rebuildProbe("v1"),
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const redeployed = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", app: app.id, files: rebuildProbe("v2") },
          headers,
        );
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-deploy-rejected");
        const answers = JSON.stringify(
          (yield* approving(client, "Ask which version answers", "call", {
            calls: { path: `tools[${JSON.stringify(app.slug)}].ping`, input: {} },
          })).structuredContent,
        );
        yield* evidence.json("deploy-rejected-retried.json", {
          redeployed: { status: redeployed.status, body: redeployed.body },
          answers,
        });
        expect(answers, "the redeploy's version is the one that answers").toContain("pong v2");
        expect(
          redeployed.status,
          `so the redeploy whose request was rejected, with the old build still answering, is tried once more and succeeds: ${JSON.stringify(redeployed.body)}`,
        ).toBe(200);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostListingAbortedBeforeBegin.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: `Listing aborted ${crypto.randomUUID().slice(0, 8)}`,
            files: rebuildProbe("v1"),
          },
          headers,
        );
        yield* evidence.json("listing-aborted.json", {
          status: created.status,
          body: created.body,
        });
        expect(
          created.status,
          `a deploy whose tool listing met the host's reset before it began lists again and succeeds: ${JSON.stringify(created.body)}`,
        ).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-listing-aborted");
        const answers = JSON.stringify(
          (yield* approving(client, "Call the deployed app", "call", {
            calls: { path: `tools[${JSON.stringify(app.slug)}].ping`, input: {} },
          })).structuredContent,
        );
        expect(answers, "and its tools answer").toContain("pong v1");
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostActivateRefused.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const files = yield* exampleFiles;
        const first = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name: "Activate an earlier deployment", files },
          headers,
        );
        expect(first.status, JSON.stringify(first.body)).toBe(200);
        const { app } = yield* body(Deployed, first);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const second = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            app: app.id,
            files: files.map((file) =>
              file.path === "index.ts" && "content" in file
                ? { ...file, content: `${file.content}\n// second\n` }
                : file,
            ),
          },
          headers,
        );
        expect(second.status, JSON.stringify(second.body)).toBe(200);
        const now = (yield* body(Deployed, second)).app.activeVersion;
        const neverHad = `dpl_${crypto.randomUUID()}`;
        const before = yield* session.send("GET", `/v1/apps/${app.id}`, undefined, headers);
        const activated = yield* session.send(
          "POST",
          `/v1/apps/${app.id}/activate`,
          { version: neverHad, expectedVersion: now },
          headers,
        );
        yield* evidence.json("activate-refused.json", {
          first: app.activeVersion,
          now,
          neverHad,
          status: activated.status,
          body: activated.body,
        });
        expect(activated.status, JSON.stringify(activated.body)).toBe(404);
        expect(activated.body).toMatchObject({
          _tag: "VersionNotFound",
          app: app.id,
          version: neverHad,
        });
        expect(JSON.stringify(activated.body)).not.toContain("no active version");
        const after = yield* session.send("GET", `/v1/apps/${app.id}`, undefined, headers);
        expect(after.body, "the refused activation changed nothing about the app").toEqual(
          before.body,
        );
      }),
    ),
  );
});
