import { expect } from "@effect/vitest";
import { localHost, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import declarations from "./openapi-refusals.verifies.ts";

const source = `import { decodeJson, defineApp, object, query, router } from "apps";
import { liveOpenapiRouter } from "apps/openapi";

const operation = (operationId, responses) => ({
  post: { operationId, responses: { "200": { description: "Done" }, ...responses } },
});
const document = {
  openapi: "3.1.0",
  info: { title: "Billing", version: "1" },
  servers: [{ url: "https://api.billing.test" }],
  paths: {
    "/attach": operation("attach", {}),
    "/bookmarks": operation("bookmarks", {}),
    "/sessions": operation("sessions", {
      default: {
        description: "Error",
        content: { "application/json": { schema: { type: "object" } } },
      },
    }),
  },
};
const answers = {
  "/attach": {
    message: "Unknown parameter: automatic_tax",
    code: "invalid_request",
    env: "private-env",
  },
  "/bookmarks": { title: "Forbidden", detail: "Bookmarks need another plan", type: "private-type" },
  "/sessions": {
    error: {
      message: "No such price: 'price_1'",
      type: "invalid_request_error",
      request_log_url: "https://dashboard.billing.test/private-log",
    },
  },
};

const answer = (path) =>
  Response.json(answers[path], { status: path === "/bookmarks" ? 403 : 400 });

export default defineApp({}, async ({ cache, signal }) => ({
  tools: router({
    own: query({ input: object({}) }, async () => decodeJson(answer("/bookmarks"), object({}))),
    api: liveOpenapiRouter({
    source: { document },
    allowedOrigin: "https://api.billing.test",
    methods: {},
    securitySchemes: {},
    oauth: [],
    cache,
    signal,
    fetch: async (input) =>
      answer(new URL(input instanceof Request ? input.url : input).pathname),
    }),
  }),
}));
`;

const Release = Schema.Struct({ version: Schema.String });

tests(declarations, {
  "states-api-message": () =>
    Effect.gen(function* () {
      const host = yield* localHost;
      const client = yield* host.http();
      const answer = (request: HttpClientRequest.HttpClientRequest) =>
        client.execute(request).pipe(
          Effect.flatMap((response) =>
            Effect.map(response.text, (text) => ({ status: response.status, text })),
          ),
          Effect.scoped,
          Effect.orDie,
        );
      const { version } = yield* answer(HttpClientRequest.get("/api/framework/release")).pipe(
        Effect.flatMap(({ text }) =>
          Schema.decodeUnknownEffect(Schema.fromJsonString(Release))(text),
        ),
        Effect.orDie,
      );
      const deployed = yield* answer(
        HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post("/v1/apps/deploy"), {
          owner: "local",
          name: "Billing",
          files: [
            { path: "index.ts", content: source },
            {
              path: "package.json",
              content: JSON.stringify({
                name: "billing",
                private: true,
                type: "module",
                dependencies: { apps: version },
              }),
            },
          ],
        }),
      );
      expect(deployed).toMatchObject({ status: 200 });
      const mcp = yield* host.mcp;
      const found = yield* mcp.callTool("search", { query: "billing", limit: 10 });
      const paths = [...new Set(JSON.stringify(found).match(/tools\.billing\.[\w.]+/gu) ?? [])]
        .filter((path) => path !== "tools.billing.api")
        .toSorted();
      expect(paths).toHaveLength(4);
      const result = yield* mcp.callTool("call", {
        calls: paths.map((path) => ({ path, input: {} })),
      });
      const refusal = (stated: string) => ({
        ok: false,
        error: { response: { message: expect.stringContaining(stated) } },
      });
      expect(result).toMatchObject({
        structuredContent: {
          execution: {
            value: [
              refusal('It stated: "Unknown parameter: automatic_tax" (code: "invalid_request").'),
              refusal('The service reported 403: "Bookmarks need another plan".'),
              refusal(`It stated: "No such price: 'price_1'" (code: "invalid_request_error").`),
              refusal('It stated: "Bookmarks need another plan".'),
            ],
          },
        },
      });
      expect(JSON.stringify(result)).not.toContain("private-");
    }),
});
