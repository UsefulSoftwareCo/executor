import { expect } from "@effect/vitest";
import { answerWhen, localInstallation, pointAccountToOnePassword, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClientRequest as Request } from "effect/http";
import declarations from "./retired-one-password.verifies.ts";

const source = `import {
  defineApp, defineProvider, mutation, object, query, router, secrets, string, userInterval, workflow,
} from "apps";
const service = defineProvider({
  name: "Library",
  auth: { key: secrets({ label: "Key", fields: object({ key: string() }) }) },
});
const show = query({ description: "Read zebra letters", input: object({}) }, async ({ user }) =>
  "opened with " + user.accounts.service.fields.key.length);
const sync = mutation({ input: object({}) }, async () => ({ done: true }));
const nightly = workflow({ input: object({}) }, async ({ step }) =>
  step.do("open", async ({ user }) => user.accounts.service.fields.key.length));
export default defineApp({ user: { accounts: { service } } }, {
  tools: router({ show, sync }),
  schedules: { hourly: userInterval({ minutes: 60 }, sync, {}) },
  workflows: { nightly },
});`;

const cause = "This account used 1Password, which Executor no longer supports.";
const action = "Reconnect it and enter the key.";
const says = expect.stringMatching(new RegExp(`${cause}.*${action}`, "su"));
const Id = Schema.Struct({ id: Schema.String });
const decode = <S extends Schema.Top>(schema: S, value: unknown) =>
  Schema.decodeUnknownEffect(schema)(value);

const opened = (start: Effect.Success<typeof localInstallation>) =>
  Effect.gen(function* () {
    const host = yield* start();
    const client = yield* host.http();
    const mcp = yield* host.mcp;
    const answer = (request: Request.HttpClientRequest) =>
      Effect.gen(function* () {
        const response = yield* client.execute(request);
        return { status: response.status, body: yield* response.json };
      }).pipe(Effect.scoped);
    const sent = (request: Request.HttpClientRequest) =>
      Effect.map(answer(request), ({ status, body }) => {
        expect(status, JSON.stringify(body)).toBe(200);
        return body;
      });
    const post = (path: string, body: object) => Request.bodyJsonUnsafe(Request.post(path), body);
    const enterKey = (app: string, body: object) =>
      sent(
        post(`/dashboard/api/apps/${app}/accounts/user/service/connections`, {
          method: "key",
          ...body,
        }),
      ).pipe(
        Effect.flatMap((saved) => decode(Id, saved)),
        Effect.map(({ id }) => id),
      );
    const call = (app: string) =>
      mcp.callTool("call", { calls: { path: `tools.${app}.show`, input: {} } });
    return { host, client, mcp, answer, sent, post, enterKey, call };
  });

tests(declarations, {
  "says-to-enter-the-key-again": () =>
    Effect.gen(function* () {
      const start = yield* localInstallation;
      const { app, account } = yield* Effect.scoped(
        Effect.gen(function* () {
          const { sent, post, enterKey, call } = yield* opened(start);
          const { version } = yield* decode(
            Schema.Struct({ version: Schema.String }),
            yield* sent(Request.get("/api/framework/release")),
          );
          const deploy = (name: string) =>
            Effect.gen(function* () {
              const deployed = yield* sent(
                post("/v1/apps/deploy", {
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
              );
              const { app } = yield* decode(Schema.Struct({ app: Id }), deployed);
              return {
                app: app.id,
                account: yield* enterKey(app.id, { fields: { key: "four" }, label: name }),
              };
            });
          const former = yield* deploy("Former");
          yield* deploy("Ordinary");
          yield* sent(
            Request.bodyJsonUnsafe(
              Request.patch(`/dashboard/api/apps/${former.app}/schedules/hourly`),
              { enabled: true, scope: "user" },
            ),
          );
          expect(yield* call("former")).toMatchObject({
            structuredContent: { execution: { value: { ok: true, value: "opened with 4" } } },
          });
          return former;
        }),
      );

      yield* pointAccountToOnePassword(start.directory, account);

      const { host, client, mcp, answer, sent, post, enterKey, call } = yield* opened(start);
      expect(yield* call("ordinary")).toMatchObject({
        structuredContent: { execution: { value: { ok: true, value: "opened with 4" } } },
      });
      expect(yield* call("former")).toMatchObject({
        structuredContent: {
          execution: {
            value: {
              ok: false,
              error: {
                message: says,
                response: { code: "OAuthReconnectRequired", message: cause, recovery: { action } },
              },
            },
          },
        },
      });
      expect(yield* mcp.callTool("search", { query: "zebra letters" })).toMatchObject({
        structuredContent: {
          items: [expect.objectContaining({ path: "tools.ordinary.show" })],
          unavailableApps: [{ app, name: "Former", reason: says }],
        },
      });
      expect(yield* sent(Request.get(`/dashboard/api/accounts/${account}`))).toMatchObject({
        account: { signIn: { state: "reconnect", reason: "one_password" } },
      });

      const refusal = {
        status: 409,
        body: { _tag: "OAuthReconnectRequired", message: cause, recovery: { action } },
      };
      for (const start of [
        Request.post(`/dashboard/api/apps/${app}/schedules/hourly/run`),
        post(`/dashboard/api/apps/${app}/workflow-runs`, { workflow: "nightly", input: {} }),
      ])
        expect(yield* answer(start)).toMatchObject(refusal);
      const waiting = Schema.Tuple([
        Schema.Struct({
          enabled: Schema.Boolean,
          nextAt: Schema.String,
          reconnectAccount: Schema.optionalKey(Schema.String),
        }),
      ]);
      const schedule = (until: (nextAt: string) => boolean) =>
        Effect.map(
          answerWhen(client, `/dashboard/api/apps/${app}/schedules`, waiting, ([{ nextAt }]) =>
            until(nextAt),
          ),
          ([settings]) => settings,
        );
      const before = yield* schedule(() => true);
      expect(before).toMatchObject({ enabled: true, reconnectAccount: account });
      yield* host.clock.advance("3610 seconds");
      expect(yield* schedule((nextAt) => nextAt !== before.nextAt)).toMatchObject({
        enabled: true,
        reconnectAccount: account,
      });
      const scheduledRuns = `/dashboard/api/scheduled-runs?app=${app}`;
      expect(yield* sent(Request.get(scheduledRuns))).toEqual([]);

      expect(yield* enterKey(app, { account, fields: { key: "seven77" } })).toBe(account);
      expect(yield* call("former")).toMatchObject({
        structuredContent: { execution: { value: { ok: true, value: "opened with 7" } } },
      });
      yield* host.clock.advance("3610 seconds");
      expect(
        yield* answerWhen(
          client,
          scheduledRuns,
          Schema.Array(Schema.Struct({ status: Schema.String })),
          (runs) => runs.some(({ status }) => status !== "running"),
        ),
      ).toMatchObject([{ status: "succeeded" }]);
      expect(yield* schedule(() => true)).not.toHaveProperty("reconnectAccount");
    }),
});
