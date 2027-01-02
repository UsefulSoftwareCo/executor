import { expect } from "@effect/vitest";
import { localInstallation, pointAccountToOnePassword, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClientRequest as Request } from "effect/http";
import declarations from "./multi-account-reconnect-isolation.verifies.ts";

const mailApp = `import {
  accountRouter, defineApp, defineProvider, mutation, object, query, router, secrets, string, userInterval,
} from "apps";
const post = defineProvider({
  name: "Post",
  auth: { key: secrets({ label: "Key", fields: object({ key: string() }) }) },
  health: async () => {},
});
const sync = mutation({ input: object({}) }, async () => ({ done: true }));
export default defineApp({ user: { accounts: { mailbox: post.many() } } }, async ({ user, signal }) => {
  const accounts = user?.accounts.mailbox ?? [];
  return {
    tools: router({
      search: query({ description: "Search zebra letters across linked mailboxes", input: object({}) }, async () =>
        accounts.map((account) => account.fields.key).sort().join(",")),
      sync,
      api: await accountRouter(
        accounts,
        (account) => router({
          read: query({ description: "Read zebra letters for one account", input: object({}) }, async () =>
            "mailbox:" + account.fields.key),
        }),
        { signal },
      ),
    }),
    schedules: { hourly: userInterval({ minutes: 60 }, sync, {}) },
  };
});`;

const Id = Schema.Struct({ id: Schema.String });
const decode = <S extends Schema.Top>(schema: S, value: unknown) =>
  Schema.decodeUnknownEffect(schema)(value);

const opened = (start: Effect.Success<typeof localInstallation>) =>
  Effect.gen(function* () {
    const host = yield* start();
    const client = yield* host.http();
    const mcp = yield* host.mcp;
    const sent = (request: Request.HttpClientRequest) =>
      Effect.gen(function* () {
        const response = yield* client.execute(request);
        const body = yield* response.json;
        expect(response.status, JSON.stringify(body)).toBe(200);
        return body;
      }).pipe(Effect.scoped);
    const post = (path: string, body: object) => Request.bodyJsonUnsafe(Request.post(path), body);
    const enterKey = (app: string, body: object) =>
      sent(
        post(`/dashboard/api/apps/${app}/accounts/user/mailbox/connections`, {
          method: "key",
          ...body,
        }),
      ).pipe(
        Effect.flatMap((saved) => decode(Id, saved)),
        Effect.map(({ id }) => id),
      );
    return { host, client, mcp, sent, post, enterKey };
  });

tests(declarations, {
  "healthy-account-keeps-working": () =>
    Effect.gen(function* () {
      const start = yield* localInstallation;
      const { app, work, personal } = yield* Effect.scoped(
        Effect.gen(function* () {
          const { mcp, sent, post, enterKey } = yield* opened(start);
          const { version } = yield* decode(
            Schema.Struct({ version: Schema.String }),
            yield* sent(Request.get("/api/framework/release")),
          );
          const deployed = yield* sent(
            post("/v1/apps/deploy", {
              owner: "local",
              name: "Zebra Mail",
              files: [
                { path: "index.ts", content: mailApp },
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
          );
          const { app } = yield* decode(Schema.Struct({ app: Id }), deployed);
          const work = yield* enterKey(app.id, { fields: { key: "work-key" }, label: "Work" });
          const personal = yield* enterKey(app.id, {
            fields: { key: "personal-key" },
            label: "Personal",
          });
          yield* sent(
            Request.bodyJsonUnsafe(
              Request.patch(`/dashboard/api/apps/${app.id}/schedules/hourly`),
              { enabled: true, scope: "user" },
            ),
          );

          expect(yield* mcp.callTool("search", { query: "zebra letters" })).toMatchObject({
            structuredContent: {
              items: expect.arrayContaining([
                expect.objectContaining({ path: `tools["zebra-mail"].search` }),
                expect.objectContaining({ path: `tools["zebra-mail"].api.read` }),
              ]),
              unavailableApps: [],
            },
          });
          expect(
            yield* mcp.callTool("call", {
              calls: { path: `tools["zebra-mail"].search`, input: {} },
            }),
          ).toMatchObject({
            structuredContent: {
              execution: { value: { ok: true, value: "personal-key,work-key" } },
            },
          });
          return { app: app.id, work, personal };
        }),
      );

      yield* pointAccountToOnePassword(start.directory, personal);

      yield* Effect.scoped(
        Effect.gen(function* () {
          const { mcp, sent } = yield* opened(start);

          expect(yield* mcp.callTool("search", { query: "zebra letters" })).toMatchObject({
            structuredContent: {
              items: expect.arrayContaining([
                expect.objectContaining({ path: `tools["zebra-mail"].search` }),
                expect.objectContaining({ path: `tools["zebra-mail"].api.read` }),
              ]),
              unavailableApps: [
                {
                  app,
                  name: "Zebra Mail",
                  router: "",
                  reason: expect.stringMatching(
                    new RegExp(`OAuthReconnectRequired.*Personal.*${personal}`, "su"),
                  ),
                },
              ],
            },
          });

          expect(
            yield* mcp.callTool("describe", {
              paths: [`tools["zebra-mail"].search`, `tools["zebra-mail"].api.read`],
            }),
          ).toMatchObject({
            structuredContent: {
              items: [
                expect.objectContaining({ path: `tools["zebra-mail"].search` }),
                expect.objectContaining({ path: `tools["zebra-mail"].api.read` }),
              ],
              missing: [],
            },
          });

          expect(
            yield* mcp.callTool("call", {
              calls: { path: `tools["zebra-mail"].search`, input: {} },
            }),
          ).toMatchObject({
            structuredContent: { execution: { value: { ok: true, value: "work-key" } } },
          });
          expect(
            yield* mcp.callTool("execute", {
              code: `return await tools["zebra-mail"].api.read({ accountId: ${JSON.stringify(work)}, input: {} });`,
            }),
          ).toMatchObject({
            structuredContent: { execution: { ok: true, value: "mailbox:work-key" } },
          });

          expect(
            yield* mcp.callTool("call", {
              calls: {
                path: `tools["zebra-mail"].api.read`,
                input: { accountId: personal, input: {} },
              },
            }),
          ).toMatchObject({
            structuredContent: {
              execution: {
                value: {
                  ok: false,
                  error: { response: { code: "OAuthReconnectRequired" } },
                },
              },
            },
          });

          const schedules = yield* sent(Request.get(`/dashboard/api/apps/${app}/schedules`));
          expect(schedules).toMatchObject([{ enabled: true }]);
          expect((schedules as ReadonlyArray<Record<string, unknown>>)[0]).not.toHaveProperty(
            "reconnectAccount",
          );
        }),
      );

      yield* pointAccountToOnePassword(start.directory, work);

      yield* Effect.scoped(
        Effect.gen(function* () {
          const { mcp, enterKey } = yield* opened(start);
          expect(yield* mcp.callTool("search", { query: "zebra letters" })).toMatchObject({
            structuredContent: {
              items: [],
              unavailableApps: [
                {
                  app,
                  name: "Zebra Mail",
                  reason: expect.stringMatching(/OAuthReconnectRequired/u),
                },
              ],
            },
          });
          expect(
            yield* mcp.callTool("call", {
              calls: { path: `tools["zebra-mail"].search`, input: {} },
            }),
          ).toMatchObject({
            structuredContent: {
              execution: {
                value: {
                  ok: false,
                  error: { response: { code: "OAuthReconnectRequired" } },
                },
              },
            },
          });

          expect(yield* enterKey(app, { account: personal, fields: { key: "restored-key" } })).toBe(
            personal,
          );
          expect(
            yield* mcp.callTool("call", {
              calls: { path: `tools["zebra-mail"].search`, input: {} },
            }),
          ).toMatchObject({
            structuredContent: { execution: { value: { ok: true, value: "restored-key" } } },
          });
          expect(yield* mcp.callTool("search", { query: "zebra letters" })).toMatchObject({
            structuredContent: {
              items: expect.arrayContaining([
                expect.objectContaining({ path: `tools["zebra-mail"].search` }),
              ]),
              unavailableApps: [
                {
                  app,
                  name: "Zebra Mail",
                  router: "",
                  reason: expect.stringMatching(new RegExp(`Work.*${work}`, "su")),
                },
              ],
            },
          });

          expect(yield* enterKey(app, { account: work, fields: { key: "work-restored" } })).toBe(
            work,
          );
          expect(yield* mcp.callTool("search", { query: "zebra letters" })).toMatchObject({
            structuredContent: {
              items: expect.arrayContaining([
                expect.objectContaining({ path: `tools["zebra-mail"].search` }),
              ]),
              unavailableApps: [],
            },
          });
          expect(
            yield* mcp.callTool("call", {
              calls: { path: `tools["zebra-mail"].search`, input: {} },
            }),
          ).toMatchObject({
            structuredContent: {
              execution: { value: { ok: true, value: "restored-key,work-restored" } },
            },
          });
        }),
      );
    }),
});
