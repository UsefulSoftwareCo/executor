import { expect } from "@effect/vitest";
import { localHost, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import declarations from "./webhook-sources-app-removed.verifies.ts";

const relayAnsweringAnHourAfterLinking = `import { defineApp, defineProvider, object, query, router, secrets, string } from "apps";

const relay = defineProvider({
  name: "Relay",
  auth: {
    token: secrets({
      label: "Relay token",
      fields: object({ token: string({ description: "Any token; the relay accepts every one" }) }),
    }),
  },
  health: async () => {},
});

const pushes = {
  account: { app: "relay" },
  config: object({}),
  state: object({}),
  register: async () => ({}),
  unregister: async () => {},
  async handle(_ctx, { request }) {
    await request.arrayBuffer();
    return new Response("ok");
  },
};

const status = query({ description: "Say the relay app is running", input: object({}) }, async () => ({ running: true }));

export default defineApp({ app: { accounts: { relay } } }, async (ctx) => {
  if (ctx.app.accounts.relay !== undefined) await new Promise((resolve) => setTimeout(resolve, 3_600_000));
  return { tools: router({ status }), webhooks: { pushes } };
});
`;

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String }) });
const Release = Schema.Struct({ version: Schema.String });
const Sources = Schema.Array(
  Schema.Struct({ status: Schema.String, failure: Schema.NullOr(Schema.String) }),
);

tests(declarations, {
  "sweep-outlives-a-removed-app": () =>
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
      const ok = <S extends Schema.Top>(
        what: string,
        request: HttpClientRequest.HttpClientRequest,
        schema: S,
      ) =>
        answer(request).pipe(
          Effect.tap(({ status, text }) =>
            status === 200
              ? Effect.void
              : Effect.die(new Error(`${what} answered ${status}: ${text}`)),
          ),
          Effect.flatMap(({ text }) =>
            Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text),
          ),
          Effect.orDie,
        );
      const { version } = yield* ok(
        "reading the framework release",
        HttpClientRequest.get("/api/framework/release"),
        Release,
      );
      const packageJson = JSON.stringify({
        name: "relay",
        private: true,
        type: "module",
        dependencies: { apps: version },
      });
      const deploy = (name: string) =>
        ok(
          `deploying ${name}`,
          HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post("/v1/apps/deploy"), {
            owner: "local",
            name,
            files: [
              { path: "index.ts", content: relayAnsweringAnHourAfterLinking },
              { path: "package.json", content: packageJson },
            ],
          }),
          Deployed,
        ).pipe(Effect.map((deployed) => deployed.app.id));
      const connect = (app: string, label: string) =>
        ok(
          `connecting the relay account ${label}`,
          HttpClientRequest.bodyJsonUnsafe(
            HttpClientRequest.post(`/dashboard/api/apps/${app}/accounts/app/relay/connections`),
            { method: "token", fields: { token: "relay-token" }, label },
          ),
          Schema.Unknown,
        );
      const sources = (app: string) =>
        ok(
          "reading the webhook sources",
          HttpClientRequest.get(`/v1/apps/${app}/webhook-sources`),
          Sources,
        );
      const savedOutcome = (app: string): Effect.Effect<typeof Sources.Type> =>
        sources(app).pipe(
          Effect.flatMap((listed) =>
            listed.some((source) => source.status === "pending")
              ? Effect.suspend(() => savedOutcome(app))
              : Effect.succeed(listed),
          ),
        );
      const sweepStartsASetup = host.clock.sleeping("90 seconds").pipe(
        Effect.as(true),
        Effect.catchTag("ClockHang", () => Effect.succeed(false)),
      );

      const stalled = yield* deploy("Stalled");
      const later = yield* deploy("Later");
      yield* connect(stalled, "Stalled relay");
      const stalledSetupStarted = yield* sweepStartsASetup;
      const deleted = yield* answer(HttpClientRequest.delete(`/v1/apps/${stalled}`));
      yield* host.clock.advance("90 seconds");
      yield* connect(later, "Later relay");
      const laterSetupStarted = yield* sweepStartsASetup;
      if (laterSetupStarted) yield* host.clock.advance("90 seconds");
      const laterSources = laterSetupStarted ? yield* savedOutcome(later) : yield* sources(later);

      expect({
        "Stalled's webhook setup started": stalledSetupStarted,
        "deleting Stalled answered": deleted.status,
        "Later's webhook setup started": laterSetupStarted,
        "Later's webhook sources": laterSources,
      }).toEqual({
        "Stalled's webhook setup started": true,
        "deleting Stalled answered": 200,
        "Later's webhook setup started": true,
        "Later's webhook sources": [{ status: "failed", failure: "registration" }],
      });
    }),
});
