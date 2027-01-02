import { expect } from "@effect/vitest";
import { localHost, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import declarations from "./deployed-format.verifies.ts";

const v1 = {
  name: "v1",
  summary: "This app's format is v1 (apps 0.0.1).",
};
const index = `import { defineApp, object, query, router, string } from "apps";

const hello = query(
  { description: "Greet", input: object({}), output: string() },
  async () => "hello",
);

export default defineApp({}, { tools: router({ hello }) });
`;

const Release = Schema.Struct({ version: Schema.String });
const Deployed = Schema.Struct({
  app: Schema.Struct({
    id: Schema.String,
    format: Schema.Struct({ name: Schema.String, summary: Schema.String }),
  }),
});

const setup = Effect.gen(function* () {
  const host = yield* localHost;
  const client = yield* host.http();
  const answer = <A>(
    schema: Schema.Codec<A, unknown>,
    request: HttpClientRequest.HttpClientRequest,
  ) =>
    client.execute(request).pipe(
      Effect.flatMap((response) => response.text),
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(schema))),
      Effect.scoped,
      Effect.orDie,
    );
  const release = yield* answer(Release, HttpClientRequest.get("/api/framework/release"));
  const files = [
    { path: "index.ts", content: index },
    {
      path: "package.json",
      content: JSON.stringify({ type: "module", dependencies: { apps: release.version } }),
    },
  ];
  return { host, answer, files };
});

tests(declarations, {
  "a-deploy-names-its-format": () =>
    Effect.gen(function* () {
      const { answer, files } = yield* setup;
      const deploy = (path: string, body: unknown) =>
        answer(Deployed, HttpClientRequest.post(path).pipe(HttpClientRequest.bodyJsonUnsafe(body)));
      const { app } = yield* deploy("/v1/apps/deploy", { owner: "local", name: "Greeter", files });
      expect(app.format).toEqual(v1);
      const again = yield* deploy(`/api/apps/${app.id}/deploy`, { files });
      expect(again.app.format).toEqual(v1);
    }),
  "a-failed-program-names-the-format-it-built": () =>
    Effect.gen(function* () {
      const { host, files } = yield* setup;
      const mcp = yield* host.mcp;
      const input = (name: string) => ({ body: { owner: "local", name, files } });
      const failed = yield* mcp.callTool("execute", {
        code: `await tools.executor.apps.deploy(${JSON.stringify(input("Greeter"))});
throw new Error("stopped after the deploy");`,
      });
      expect(failed).toMatchObject({
        structuredContent: {
          execution: {
            ok: false,
            toolCalls: [
              {
                name: "executor.apps.deploy",
                outcome: "success",
                deployedFormat: v1.summary,
              },
            ],
          },
        },
      });
      const called = yield* mcp.callTool("call", {
        calls: { path: "tools.executor.apps.deploy", input: input("Second greeter") },
      });
      expect(called).toMatchObject({
        structuredContent: {
          execution: { ok: true, toolCalls: [{ outcome: "success", deployedFormat: v1.summary }] },
        },
      });
    }),
});
