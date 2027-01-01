import { expect } from "@effect/vitest";
import { fixedAnswer, localHost, startFixedServer, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { type HttpClient, HttpClientRequest } from "effect/http";
import declarations from "./failed-install.verifies.ts";

const source = (
  imported: string,
) => `import { defineApp, object, query, router, string } from "apps";
${imported}
const hello = query({ input: object({}), output: string() }, async () => "hello");
export default defineApp({}, { tools: router({ hello }) });
`;

const deployWith = (
  client: HttpClient.HttpClient,
  dependencies: Readonly<Record<string, string>>,
  imported = "",
) =>
  Effect.gen(function* () {
    const response = yield* client.execute(
      HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post("/v1/apps/deploy"), {
        owner: "local",
        name: "Install",
        files: [
          { path: "index.ts", content: source(imported) },
          {
            path: "package.json",
            content: JSON.stringify({ name: "install", type: "module", dependencies }),
          },
        ],
      }),
    );
    return { status: response.status, body: yield* response.json };
  });

const advice = "Check that Executor can reach the npm registry";

tests(declarations, {
  "says-why": () =>
    Effect.gen(function* () {
      const client = yield* (yield* localHost).http();
      const unreachable = yield* deployWith(client, { apps: "http://127.0.0.1:1/apps.tgz" });
      expect(unreachable).toMatchObject({
        status: 422,
        body: {
          _tag: "VersionBuildFailed",
          stage: "dependencies",
          reason: expect.stringMatching(/^Installing apps@.* failed: .*the connection failed/u),
          message: expect.stringContaining(advice),
        },
      });
      expect(unreachable.body).toHaveProperty("reason", expect.stringContaining(advice));
      const server = yield* startFixedServer({}, { otherwise: fixedAnswer(404, {}) });
      const absent = yield* deployWith(client, { apps: `${server.url}/apps.tgz` });
      expect(absent).toMatchObject({
        status: 422,
        body: {
          _tag: "VersionBuildFailed",
          stage: "dependencies",
          reason: expect.stringContaining("the tarball download answered HTTP 404"),
        },
      });
      expect(JSON.stringify(absent.body)).not.toContain(advice);
      const release = yield* client.execute(HttpClientRequest.get("/api/framework/release")).pipe(
        Effect.flatMap(({ json }) => json),
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.Struct({ version: Schema.String }))),
      );
      const imported = yield* deployWith(
        client,
        { apps: release.version, notes: "http://127.0.0.1:1/notes.tgz" },
        'import "notes";',
      );
      expect(imported).toMatchObject({
        status: 422,
        body: {
          _tag: "VersionBuildFailed",
          stage: "dependencies",
          reason: expect.stringMatching(/^Installing notes@.* failed: .*the connection failed/u),
        },
      });
      expect(imported.body).toHaveProperty("reason", expect.stringContaining(advice));
      for (const { body } of [unreachable, absent, imported])
        expect(JSON.stringify(body)).not.toContain("to package.json dependencies");
    }),
});
