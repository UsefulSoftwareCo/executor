import { expect } from "@effect/vitest";
import { Effect, Layer, Schedule, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { randomUUID } from "node:crypto";
import { body, type Session } from "./api.ts";
import { readAppDirectory } from "./app-source.ts";
import { emulatorRequest } from "./emulators.ts";
import { Evidence } from "./evidence.ts";
import { Target } from "./platform.ts";
import { appAddress, selfHostAppsHostSetup } from "./self-host-apps.ts";

const appDirectory = "packages/apps-next/test-apps/x-webhook-route";
const pages = "/dashboard/api/apps-host/apps";
const owner = { username: "owner", user_id: "1001", name: "Owner" };
const friend = { username: "friend", user_id: "2002", name: "Friend" };
const clientId = "x-route-client";
const clientSecret = "x-route-secret";

const Called = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(true),
    value: Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
  }),
});
const Instance = Schema.Struct({ providerBaseUrl: Schema.String });
const Token = Schema.Struct({ access_token: Schema.String });
const Webhooks = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({ id: Schema.String, url: Schema.String, valid: Schema.Boolean }),
  ),
});
const Created = Schema.Struct({ id: Schema.String });
const Started = Schema.Struct({ authorizationUrl: Schema.String });
const Challenge = Schema.Struct({
  crc_token: Schema.String,
  expected_response_tokens: Schema.Array(Schema.String),
});
const Arrived = Schema.Struct({ dm_event_id: Schema.String });
const Previewed = Schema.Struct({
  deliveries: Schema.Array(
    Schema.Struct({ headers: Schema.Record(Schema.String, Schema.String), body: Schema.String }),
  ),
});
const Messages = Schema.Array(
  Schema.Struct({ id: Schema.String, sender_id: Schema.String, text: Schema.String }),
);

const unredirected = Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual" });
const outbound = (request: HttpClientRequest.HttpClientRequest) =>
  Effect.flatMap(Effect.service(HttpClient.HttpClient), (client) => client.execute(request)).pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.provide(unredirected),
  );

const until = <A, E, R>(check: Effect.Effect<A, E, R>, times = 120) =>
  check.pipe(Effect.retry({ schedule: Schedule.spaced("1 second"), times }));

export const hostedXWebhookRoute = (kind: "self-host" | "cloud") =>
  Effect.gen(function* () {
    const setup = yield* selfHostAppsHostSetup;
    const { api, actors, prefix, deploy, linkKey, setSetting, setAudience } = setup;
    const target = yield* Target,
      evidence = yield* Evidence;
    const manager = actors.owner,
      member = actors.member;

    const x = (yield* emulatorRequest("https://x.emulators.dev", "/_emulate/instances", {
      instance: `executor-x-route-${randomUUID()}`,
    }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Instance)))).providerBaseUrl;
    yield* emulatorRequest(x, "/_emulate/seed", {
      users: [owner, friend],
      ...(kind === "self-host" ? { webhook_crc_delivery: "control" } : {}),
    });
    const emulator = <A>(schema: Schema.Codec<A>, path: string, payload?: unknown) =>
      emulatorRequest(x, path, payload).pipe(Effect.flatMap(Schema.decodeUnknownEffect(schema)));

    const files = (yield* readAppDirectory(appDirectory))
      .filter((file) => !file.path.startsWith("test/"))
      .map((file) =>
        file.path === "x-endpoint.ts"
          ? {
              ...file,
              content: `export const xApi = ${JSON.stringify(x)};\nexport const xAuthorize = ${JSON.stringify(`${x}/2/oauth2/authorize`)};\n`,
            }
          : file,
      );
    const app = yield* deploy(manager, `X route ${randomUUID().slice(0, 8)}`, files);
    yield* setAudience(app.id, { kind: "everyone" });
    yield* setSetting(manager, app.id, "X_CLIENT_SECRET", clientSecret);

    const registered = yield* api.request(manager, "POST", `${prefix}/oauth-clients`, {
      issuer: `${x}/2/oauth2/token`,
      clientId,
      clientSecret,
    });
    expect(registered.status, JSON.stringify(registered.body)).toBe(200);
    const client = (yield* body(Schema.Struct({ client: Created }), registered)).client;
    let seeded = false;
    const appToken = Effect.gen(function* () {
      return yield* outbound(
        HttpClientRequest.post(`${x}/2/oauth2/token`).pipe(
          HttpClientRequest.basicAuth(clientId, clientSecret),
          HttpClientRequest.bodyUrlParams({ grant_type: "client_credentials" }),
        ),
      ).pipe(
        Effect.flatMap((response) => response.json),
        Effect.flatMap(Schema.decodeUnknownEffect(Token)),
      );
    });
    const linkX = (actor: Session, as: typeof owner) =>
      Effect.gen(function* () {
        const connection = yield* Effect.flatMap(
          api.request(actor, "POST", `${pages}/${app.id}/accounts/x/connections`),
          (response) => {
            expect(response.status, JSON.stringify(response.body)).toBe(200);
            return body(Schema.Struct({ connection: Schema.String }), response);
          },
        );
        const started = yield* Effect.flatMap(
          api.request(actor, "POST", `${prefix}/connections/${connection.connection}/oauth/start`, {
            method: "oauth",
            client: { id: client.id },
          }),
          (response) => {
            expect(response.status, JSON.stringify(response.body)).toBe(200);
            return body(Started, response);
          },
        );
        const authorize = new URL(started.authorizationUrl);
        if (!seeded) {
          yield* emulatorRequest(x, "/_emulate/seed", {
            oauth_clients: [
              {
                client_id: clientId,
                client_secret: clientSecret,
                client_type: "confidential",
                name: "X route",
                redirect_uris: [authorize.searchParams.get("redirect_uri") ?? ""],
              },
            ],
          });
          seeded = true;
          yield* linkKey(manager, app.id, "xApp", (yield* appToken).access_token);
        }
        const consent = new URLSearchParams({ user_id: as.user_id });
        for (const name of [
          "redirect_uri",
          "scope",
          "state",
          "client_id",
          "code_challenge",
          "code_challenge_method",
        ])
          consent.set(name, authorize.searchParams.get(name) ?? "");
        const callbackUrl = yield* outbound(
          HttpClientRequest.post(`${x}/2/oauth2/authorize/consent`).pipe(
            HttpClientRequest.bodyUrlParams(consent),
          ),
        ).pipe(Effect.map((response) => response.headers["location"] ?? ""));
        const completed = yield* api.request(
          actor,
          "POST",
          `${prefix}/connections/${connection.connection}/oauth/complete`,
          { callbackUrl },
        );
        expect(completed.status, JSON.stringify(completed.body)).toBe(200);
      });

    yield* linkX(manager, owner);
    const bearer = (yield* appToken).access_token;
    const webhooks = outbound(
      HttpClientRequest.get(`${x}/2/webhooks`).pipe(HttpClientRequest.bearerToken(bearer)),
    ).pipe(
      Effect.flatMap((response) => response.json),
      Effect.flatMap(Schema.decodeUnknownEffect(Webhooks)),
    );
    const first = yield* until(
      Effect.flatMap(webhooks, (hooks) =>
        hooks.data.length === 1 ? Effect.succeed(hooks.data[0]!) : Effect.fail("no webhook yet"),
      ),
    );
    yield* linkX(member, friend);
    yield* Effect.sleep("5 seconds");
    const both = yield* webhooks;
    expect(
      both.data.map((hook) => hook.id),
      "both members share the app's one webhook",
    ).toEqual([first.id]);
    expect(new URL(first.url).pathname, "the app's one address").toBe("/webhooks/x");

    const host = kind === "self-host" ? yield* setup.appHost(app) : "";
    const atApp = (
      path: string,
      send?: { readonly method: string; readonly body: string },
      headers: Record<string, string> = {},
    ) => appAddress(target.metadata.origin, host, path, headers, send);

    if (kind === "self-host") {
      const challenge = yield* emulator(Challenge, `/_emulate/x/webhooks/${first.id}/challenge`);
      const answered = yield* atApp(
        `/webhooks/x?crc_token=${encodeURIComponent(challenge.crc_token)}`,
      );
      expect(answered.status, answered.text).toBe(200);
      const token = (JSON.parse(answered.text) as { response_token: string }).response_token;
      expect(
        challenge.expected_response_tokens,
        "X's CRC answered with the app's secret",
      ).toContain(token);
      const reported = yield* emulator(
        Schema.Struct({ valid: Schema.Boolean }),
        `/_emulate/x/webhooks/${first.id}/challenge`,
        { response_token: token },
      );
      expect(reported.valid).toBe(true);
    } else {
      const valid = yield* until(
        Effect.flatMap(webhooks, (hooks) =>
          hooks.data[0]?.valid === true
            ? Effect.succeed(hooks.data[0])
            : Effect.fail("not valid yet"),
        ),
      );
      expect(valid.valid, "X's CRC to the app's Cloud address was answered").toBe(true);
    }

    const send = (to: typeof owner, from: typeof owner, text: string) =>
      Effect.gen(function* () {
        const arrived = yield* emulator(Arrived, "/_emulate/x/dm/arrive", {
          to: to.username,
          from: from.username,
          text,
        });
        if (kind === "cloud") return [];
        const preview = yield* emulator(Previewed, "/_emulate/x/dm/preview-delivery", {
          dm_event_id: arrived.dm_event_id,
          for_user_id: to.user_id,
        });
        for (const delivery of preview.deliveries) {
          const posted = yield* atApp(
            "/webhooks/x",
            { method: "POST", body: delivery.body },
            delivery.headers,
          );
          expect(posted.status, `${text}: ${posted.text}`).toBe(204);
        }
        return preview.deliveries;
      });
    const asks = (actor: Session, label: string) =>
      Effect.gen(function* () {
        const who = yield* setup.agent(actor, label);
        return Effect.flatMap(
          who.tool(
            `${label} lists their messages`,
            "call",
            { calls: { path: `tools[${JSON.stringify(app.slug)}].my_messages`, input: {} } },
            Called,
          ),
          (called) => Schema.decodeUnknownEffect(Messages)(called.execution.value.value),
        );
      });
    const managerSees = yield* asks(manager, "manager");
    const memberSees = yield* asks(member, "member");
    const arrives = (sees: typeof managerSees, text: string) =>
      until(
        Effect.flatMap(sees, (rows) =>
          rows.some((row) => row.text === text) ? Effect.succeed(rows) : Effect.fail("not yet"),
        ),
      );

    const toOwner = yield* send(owner, friend, "for the owner's X account");
    yield* send(friend, owner, "for the friend's X account");
    const managerRows = yield* arrives(managerSees, "for the owner's X account");
    const memberRows = yield* arrives(memberSees, "for the friend's X account");
    yield* evidence.json("what-each-member-sees.json", { managerRows, memberRows });
    expect(
      managerRows.map((row) => row.text),
      "the manager sees only their X account's message",
    ).toEqual(["for the owner's X account"]);
    expect(
      memberRows.map((row) => row.text),
      "the member sees only theirs",
    ).toEqual(["for the friend's X account"]);

    const forgedBody = JSON.stringify({
      data: { event_type: "dm.received", filter: { user_id: owner.user_id }, payload: {} },
    });
    const forged =
      kind === "self-host"
        ? (yield* atApp(
            "/webhooks/x",
            { method: "POST", body: forgedBody },
            { ...toOwner[0]!.headers, "content-length": String(Buffer.byteLength(forgedBody)) },
          )).status
        : (yield* outbound(
            HttpClientRequest.post(first.url).pipe(
              HttpClientRequest.setHeader("x-twitter-webhooks-signature-oauth2", "sha256=AAAA"),
              HttpClientRequest.bodyText(forgedBody, "application/json"),
            ),
          ).pipe(
            Effect.retry({
              while: (error) =>
                error._tag === "HttpClientError" && error.reason._tag === "TransportError",
              schedule: Schedule.spaced("3 seconds"),
              times: 40,
            }),
          )).status;
    expect(forged, "a delivery not signed with the app's secret is refused").toBe(401);

    const unlinked = yield* api.request(manager, "DELETE", `${pages}/${app.id}/accounts/x/link`);
    expect(unlinked.status, JSON.stringify(unlinked.body)).toBe(200);
    if (kind === "self-host") {
      const arrived = yield* emulator(Arrived, "/_emulate/x/dm/arrive", {
        to: owner.username,
        from: friend.username,
        text: "after the owner unlinked",
      });
      const preview = yield* until(
        Effect.flatMap(
          emulator(Previewed, "/_emulate/x/dm/preview-delivery", {
            dm_event_id: arrived.dm_event_id,
            for_user_id: owner.user_id,
          }),
          (found) =>
            found.deliveries.length === 0
              ? Effect.succeed(found)
              : Effect.fail("the owner's subscription is still there"),
        ),
        30,
      );
      expect(preview.deliveries, "unlinking unsubscribed the owner's X account").toEqual([]);
    }
    yield* send(friend, owner, "still for the friend");
    yield* arrives(memberSees, "still for the friend");
  });
