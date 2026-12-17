import { expect } from "@effect/vitest";
import { localHost, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import declarations from "./webhook-registration.verifies.ts";

type Registration = "stall-evaluation" | "await-handshake" | "ready";

const relayApp = (
  registration: Registration,
) => `import { defineApp, defineProvider, object, query, router, secrets, string } from "apps";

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
  async register() {
    if (${registration === "await-handshake"}) await new Promise((resolve) => setTimeout(resolve, 3_600_000));
    return {};
  },
  unregister: async () => {},
  async handle(_ctx, { request }) {
    await request.arrayBuffer();
    const challenge = request.headers.get("x-hook-secret");
    return new Response(null, { headers: {
      ...(challenge === null || request.method !== "POST" ? {} : { "X-Hook-Secret": challenge }),
      "Set-Cookie": "session=1",
      "Content-Security-Policy": "default-src *",
      "X-App-Debug": "1",
    } });
  },
};

const status = query({ description: "Say the relay app is running", input: object({}) }, async () => ({ running: true }));

export default defineApp({ app: { accounts: { relay } } }, async (ctx) => {
  if (${registration === "stall-evaluation"} && ctx.app.accounts.relay !== undefined) await new Promise((resolve) => setTimeout(resolve, 3_600_000));
  return { tools: router({ status }), webhooks: { pushes } };
});
`;

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String }) });
const Release = Schema.Struct({ version: Schema.String });
const Sources = Schema.Array(
  Schema.Struct({ status: Schema.String, failure: Schema.NullOr(Schema.String) }),
);

const setup = Effect.gen(function* () {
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
        status === 200 ? Effect.void : Effect.die(new Error(`${what} answered ${status}: ${text}`)),
      ),
      Effect.flatMap(({ text }) => Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text)),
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
  const deploy = (name: string, registration: Registration) =>
    ok(
      `deploying ${name}`,
      HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post("/v1/apps/deploy"), {
        owner: "local",
        name,
        files: [
          { path: "index.ts", content: relayApp(registration) },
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
  return { host, answer, ok, deploy, connect, sources };
});

tests(declarations, {
  "sweep-outlives-a-removed-app": () =>
    Effect.gen(function* () {
      const { host, answer, deploy, connect, sources } = yield* setup;
      const stalled = yield* deploy("Stalled", "stall-evaluation");
      const later = yield* deploy("Later", "ready");
      yield* connect(stalled, "Stalled relay");
      yield* host.clock.sleeping("90 seconds");
      const deleted = yield* answer(HttpClientRequest.delete(`/v1/apps/${stalled}`));
      expect(deleted.status).toBe(200);
      yield* host.clock.advance("90 seconds");

      yield* connect(later, "Later relay");
      yield* host.clock.advance("5 seconds");
      const workflowAndWebhookWorkers = 2;
      yield* host.clock.sleeping("5 seconds", workflowAndWebhookWorkers);
      const laterSources = yield* sources(later);
      expect(laterSources).toEqual([{ status: "ready", failure: null }]);
      expect(host.logs().filter((line) => line.includes("Webhook source reconciliation"))).toEqual([
        expect.stringContaining("Webhook source reconciliation failed"),
      ]);
    }),
  "asana-hook-secret": () =>
    Effect.gen(function* () {
      const { host, ok, deploy, connect } = yield* setup;
      const app = yield* deploy("Handshake", "await-handshake");
      yield* connect(app, "Handshake relay");
      yield* host.clock.sleeping("45 seconds");
      const [hook] = yield* ok(
        "reading the pending subscription",
        HttpClientRequest.get(`/v1/apps/${app}/webhooks`),
        Schema.Tuple([Schema.Struct({ callbackUrl: Schema.String, status: Schema.String })]),
      );
      expect(hook.status).toBe("pending");
      const provider = yield* host.http({ credential: "none", cookies: "none" });
      const callback = (request: HttpClientRequest.HttpClientRequest) =>
        provider
          .execute(HttpClientRequest.setHeader(request, "X-Hook-Secret", "asana-challenge"))
          .pipe(
            Effect.flatMap((response) =>
              Effect.map(response.text, (body) => ({
                status: response.status,
                headers: response.headers,
                body,
              })),
            ),
            Effect.scoped,
          );
      const path = new URL(hook.callbackUrl).pathname;
      const handshake = yield* callback(HttpClientRequest.post(path));
      expect(handshake.status).toBe(200);
      expect(handshake.body).toBe("");
      expect(handshake.headers["x-hook-secret"]).toBe("asana-challenge");
      expect(handshake.headers["set-cookie"]).toBeUndefined();
      expect(handshake.headers["x-app-debug"]).toBeUndefined();
      expect(handshake.headers["content-security-policy"]).toBe(
        "sandbox; default-src 'none'; frame-ancestors 'none'",
      );
      const ignored = yield* callback(HttpClientRequest.get(path));
      expect(ignored.status).toBe(200);
      expect(ignored.headers["x-hook-secret"]).toBeUndefined();
      yield* host.clock.advance("45 seconds");
    }),
});
