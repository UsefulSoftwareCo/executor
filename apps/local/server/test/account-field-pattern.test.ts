import { expect } from "@effect/vitest";
import { localHost, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClientRequest as Request } from "effect/http";
import declarations from "./account-field-pattern.verifies.ts";

const library = `
import { defineApp, defineProvider, jsonSchema, object, query, router, secrets } from "apps";

const key = jsonSchema({ type: "string", minLength: 4, pattern: "^lib_[a-z]+$" });
const books = defineProvider({
  name: "Library",
  auth: { key: secrets({ label: "Key", fields: object({ key }) }) },
  health: async () => {},
});
export default defineApp({ user: { accounts: { library: books } } }, async ({ user }) => ({
  tools: router({
    card: query({ description: "Card", input: object({}) }, async () => user?.accounts.library.fields.key),
  }),
}));
`;

const decode = <S extends Schema.Top>(schema: S, text: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text);
const Id = Schema.Struct({ id: Schema.String });

tests(declarations, {
  "links-with-a-pattern": () =>
    Effect.gen(function* () {
      const host = yield* localHost;
      const client = yield* host.http();
      const answer = (request: Request.HttpClientRequest) =>
        Effect.gen(function* () {
          const response = yield* client.execute(request);
          return { status: response.status, text: yield* response.text };
        }).pipe(Effect.scoped);
      const { version } = yield* decode(
        Schema.Struct({ version: Schema.String }),
        (yield* answer(Request.get("/api/framework/release"))).text,
      );
      const deployed = yield* answer(
        Request.bodyJsonUnsafe(Request.post("/v1/apps/deploy"), {
          owner: "local",
          name: "Library",
          files: [
            { path: "index.ts", content: library },
            {
              path: "package.json",
              content: JSON.stringify({
                name: "library",
                type: "module",
                dependencies: { apps: version },
              }),
            },
          ],
        }),
      );
      expect(deployed.status, deployed.text).toBe(200);
      const { app } = yield* decode(Schema.Struct({ app: Id }), deployed.text);
      const link = (key: unknown) =>
        answer(
          Request.bodyJsonUnsafe(
            Request.post(`/dashboard/api/apps/${app.id}/accounts/user/library/connections`),
            { method: "key", fields: { key }, label: "Home" },
          ),
        );
      for (const key of [5, "lib"]) expect((yield* link(key)).status).toBe(422);
      const linked = yield* link("lib_card");
      expect(linked.status, linked.text).toBe(200);
      const mcp = yield* host.mcp;
      expect(
        yield* mcp.callTool("call", { calls: { path: "tools.library.card", input: {} } }),
      ).toMatchObject({
        structuredContent: { execution: { value: { ok: true, value: "lib_card" } } },
      });
    }),
});
