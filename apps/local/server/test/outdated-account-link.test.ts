import { expect } from "@effect/vitest";
import { localHost, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClientRequest as Request } from "effect/http";
import declarations from "./outdated-account-link.verifies.ts";

const source = (provider: string) => `
import { defineApp, defineProvider, object, query, router, secrets, string } from "apps";
const desk = defineProvider({
  name: "${provider}",
  auth: { token: secrets({ label: "Token", fields: object({ token: string({ title: "Token" }) }) }) },
});
const accounts = query({ input: object({}) }, async (ctx) => ({
  app: ctx.app.accounts.team.map(({ id }) => id),
  user: (ctx.user?.accounts.own ?? []).map(({ id }) => id),
}));
export default defineApp(
  { app: { accounts: { team: desk.many() } }, user: { accounts: { own: desk.many() } } },
  { tools: router({ accounts }) },
);
`;

const decode = <S extends Schema.Top>(schema: S, text: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text);

const setup = Effect.gen(function* () {
  const client = yield* (yield* localHost).http();
  const send = (request: Request.HttpClientRequest) =>
    client.execute(request).pipe(
      Effect.flatMap((response) =>
        Effect.map(response.text, (text) => ({ status: response.status, text })),
      ),
      Effect.scoped,
    );
  const sent = (request: Request.HttpClientRequest) =>
    Effect.gen(function* () {
      const { status, text } = yield* send(request);
      expect(status, text).toBe(200);
      return text;
    });
  const { version } = yield* decode(
    Schema.Struct({ version: Schema.String }),
    yield* sent(Request.get("/api/framework/release")),
  );
  const deploy = (provider: string, app?: string) =>
    Effect.gen(function* () {
      const deployed = yield* sent(
        Request.bodyJsonUnsafe(Request.post("/v1/apps/deploy"), {
          owner: "local",
          ...(app === undefined ? { name: "Desk" } : { app }),
          files: [
            { path: "index.ts", content: source(provider) },
            {
              path: "package.json",
              content: JSON.stringify({
                name: "desk",
                type: "module",
                dependencies: { apps: version },
              }),
            },
          ],
        }),
      );
      return (yield* decode(Schema.Struct({ app: Schema.Struct({ id: Schema.String }) }), deployed))
        .app.id;
    });
  const app = yield* deploy("Desk");
  const connect = (requirement: string, label: string) =>
    sent(
      Request.bodyJsonUnsafe(
        Request.post(`/dashboard/api/apps/${app}/accounts/${requirement}/connections`),
        { method: "token", fields: { token: "desk-token" }, label },
      ),
    );
  const linked = (scope: "app" | "user") =>
    Effect.gen(function* () {
      const text = yield* sent(Request.get(`/dashboard/api/apps/${app}/accounts/${scope}`));
      const links = yield* decode(
        Schema.Array(
          Schema.Struct({ account: Schema.Struct({ id: Schema.String, label: Schema.String }) }),
        ),
        text,
      );
      return new Map(links.map(({ account }) => [account.label, account.id]));
    });
  const call = send(
    Request.bodyJsonUnsafe(Request.post("/v1/tools/call"), { app, tool: "accounts", input: {} }),
  );
  yield* connect("app/team", "old team");
  yield* connect("user/own", "old own");
  yield* deploy("Desk v2", app);
  return { call, connect, linked };
});

tests(declarations, {
  "calls-skip-outdated-accounts": () =>
    Effect.gen(function* () {
      const { call, connect, linked } = yield* setup;
      const none = yield* call;
      expect(none.status, none.text).toBe(422);
      expect(none.text).toContain("AccountSelectionInvalid");
      yield* connect("app/team", "new team");
      yield* connect("user/own", "new own");
      const app = yield* linked("app");
      const user = yield* linked("user");
      expect([...app.keys(), ...user.keys()].sort()).toEqual([
        "new own",
        "new team",
        "old own",
        "old team",
      ]);
      const answered = yield* call;
      expect(answered.status, answered.text).toBe(200);
      expect(answered.text).toContain(
        JSON.stringify({ app: [app.get("new team")], user: [user.get("new own")] }),
      );
    }),
});
