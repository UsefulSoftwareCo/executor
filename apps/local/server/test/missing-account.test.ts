import { expect } from "@effect/vitest";
import { localHost, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClientRequest as Request } from "effect/http";
import declarations from "./missing-account.verifies.ts";

const mail = `
import { accountRouter, defineApp, defineProvider, object, query, router, secrets, string } from "apps";

const post = defineProvider({
  name: "Post",
  auth: { key: secrets({ label: "Key", fields: object({ key: string() }) }) },
  health: async () => {},
});
export default defineApp({ user: { accounts: { mailbox: post.many() } } }, async ({ user, signal }) => ({
  tools: await accountRouter(
    user?.accounts.mailbox ?? [],
    () => router({ letters: query({ description: "Read zebra letters", input: object({}) }, async () => "read") }),
    { signal },
  ),
}));
`;
const notes = `
import { defineApp, object, query, router } from "apps";

export default defineApp({}, {
  tools: router({ letters: query({ description: "Read zebra letters", input: object({}) }, async () => "kept") }),
});
`;

const decode = <S extends Schema.Top>(schema: S, text: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text);
const Id = Schema.Struct({ id: Schema.String });
const path = `tools["zebra-mail"].letters`;
const notice = expect.stringMatching(
  /AppAccountRequired.*requirement “mailbox”.*appAccounts\.userConnect/su,
);

tests(declarations, {
  "names-the-account-to-link": () =>
    Effect.gen(function* () {
      const host = yield* localHost;
      const client = yield* host.http();
      const sent = (request: Request.HttpClientRequest) =>
        Effect.gen(function* () {
          const response = yield* client.execute(request);
          const text = yield* response.text;
          expect(response.status, text).toBe(200);
          return text;
        }).pipe(Effect.scoped);
      const { version } = yield* decode(
        Schema.Struct({ version: Schema.String }),
        yield* sent(Request.get("/api/framework/release")),
      );
      const deploy = (name: string, source: string) =>
        sent(
          Request.bodyJsonUnsafe(Request.post("/v1/apps/deploy"), {
            owner: "local",
            name,
            files: [
              { path: "index.ts", content: source },
              {
                path: "package.json",
                content: JSON.stringify({
                  name: "app",
                  type: "module",
                  dependencies: { apps: version },
                }),
              },
            ],
          }),
        ).pipe(
          Effect.flatMap((text) => decode(Schema.Struct({ app: Id }), text)),
          Effect.map(({ app }) => app.id),
        );
      const app = yield* deploy("Zebra Mail", mail);
      yield* deploy("Notes", notes);
      const mcp = yield* host.mcp;
      const answers = (input: object) =>
        Effect.gen(function* () {
          return {
            search: yield* mcp.callTool("search", { query: "zebra mail letters" }),
            describe: yield* mcp.callTool("describe", { paths: [path] }),
            call: yield* mcp.callTool("call", { calls: { path, input } }),
            program: yield* mcp.callTool("execute", {
              code: `return await ${path}(${JSON.stringify(input)});`,
            }),
          };
        });

      const letters = expect.objectContaining({ path: "tools.notes.letters" });
      const unavailableApps = [{ app, name: "Zebra Mail", reason: notice }];
      const before = yield* answers({});
      expect(before.search).toMatchObject({
        structuredContent: { items: [letters], unavailableApps },
      });
      expect(before.describe).toMatchObject({
        structuredContent: { items: [], missing: [{ path }], unavailableApps },
      });
      expect(before.call).toMatchObject({
        structuredContent: {
          execution: { value: { ok: false, error: { response: { code: "AppAccountRequired" } } } },
        },
      });
      expect(before.program).toMatchObject({
        structuredContent: {
          execution: { ok: false, error: { response: { code: "AppAccountRequired" } } },
        },
      });
      expect(yield* mcp.callTool("search", { query: "letters" })).toMatchObject({
        structuredContent: { items: [letters], unavailableApps: [] },
      });

      const { id: accountId } = yield* sent(
        Request.bodyJsonUnsafe(
          Request.post(`/dashboard/api/apps/${app}/accounts/user/mailbox/connections`),
          { method: "key", fields: { key: "one" }, label: "Home" },
        ),
      ).pipe(Effect.flatMap((text) => decode(Id, text)));
      const after = yield* answers({ accountId, input: {} });
      expect(after.search).toMatchObject({
        structuredContent: {
          items: expect.arrayContaining([letters, expect.objectContaining({ path })]),
          unavailableApps: [],
        },
      });
      expect(after.describe).toMatchObject({
        structuredContent: { items: [{ path }], missing: [] },
      });
      expect(after.describe).not.toHaveProperty("structuredContent.unavailableApps");
      expect(after.call).toMatchObject({
        structuredContent: { execution: { value: { ok: true, value: "read" } } },
      });
      expect(after.program).toMatchObject({
        structuredContent: { execution: { ok: true, value: "read" } },
      });
    }),
});
