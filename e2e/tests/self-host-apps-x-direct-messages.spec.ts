import { expect, layer } from "@effect/vitest";
import { Clock, Effect, Layer, Schedule, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { scenarios } from "../test-plan.ts";
import { expectProgressWhileXSends, sentFnv1a } from "../support/x-media-checks.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { body } from "../support/api.ts";
import { McpClient } from "../support/mcp-client.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { Target } from "../support/platform.ts";
import { emulatorRequest } from "../support/emulators.ts";
import { appAddress, selfHostAppsHostSetup } from "../support/self-host-apps.ts";

const appDirectory = "packages/apps-next/test-apps/x-direct-messages";
const owner = { username: "owner", user_id: "1001", name: "Owner" };
const friend = { username: "friend", user_id: "2002", name: "Friend" };
const clientId = "x-dms-client";
const clientSecret = "x-dms-secret";
const history = 1_050;
const readWindow = { limit: 3, window_seconds: 5 };

const Called = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(true),
    value: Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
  }),
});
const Instance = Schema.Struct({ providerBaseUrl: Schema.String });
const Token = Schema.Struct({ access_token: Schema.String });
const Webhooks = Schema.Struct({ data: Schema.Array(Schema.Struct({ id: Schema.String })) });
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
const LedgerEntry = Schema.Struct({
  timestamp: Schema.String,
  path: Schema.String,
  query: Schema.String,
  operationId: Schema.optional(Schema.String),
  response: Schema.Struct({
    status: Schema.Number,
    headers: Schema.Record(Schema.String, Schema.String),
  }),
});
const Ledger = Schema.Struct({ entries: Schema.Array(LedgerEntry) });
const Conversation = Schema.Struct({ conversation_id: Schema.String, messages: Schema.Number });
const Message = Schema.Struct({ text: Schema.NullOr(Schema.String) });
const MiB = 1024 * 1024;
const mediaSize = 90 * MiB;
const paced = { chunks: 300, interval_ms: 100 };
const ArrivedWithMedia = Schema.Struct({
  dm_event_id: Schema.String,
  media_keys: Schema.Array(Schema.String),
});
const WithAttachments = Schema.Struct({
  attachments: Schema.Array(
    Schema.Struct({
      media_key: Schema.String,
      stored: Schema.Boolean,
      size: Schema.NullOr(Schema.Number),
      received: Schema.NullOr(Schema.Number),
      fnv1a: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
});
const Status = Schema.Struct({
  state: Schema.String,
  pages: Schema.Number,
  complete: Schema.Boolean,
});

const unredirected = Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual" });
const outbound = (request: HttpClientRequest.HttpClientRequest) =>
  Effect.flatMap(Effect.service(HttpClient.HttpClient), (client) => client.execute(request)).pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.provide(unredirected),
  );

const until = <A, E, R>(check: Effect.Effect<A, E, R>) =>
  check.pipe(Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 240 }));

layer(HostedLive, { excludeTestServices: true })("Self-host X direct messages app", (it) => {
  it.effect(
    scenarios.selfHostAppsXDm.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, prefix, deploy, linkKey, setSetting, appHost, agent, setAudience } =
            yield* selfHostAppsHostSetup;
          const target = yield* Target,
            evidence = yield* Evidence;
          const manager = actors.owner,
            member = actors.member;

          const instance = yield* emulatorRequest(
            "https://x.emulators.dev",
            "/_emulate/instances",
            {
              instance: `executor-x-dms-${actors.organization.id}`,
            },
          ).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Instance)));
          const x = instance.providerBaseUrl;
          yield* emulatorRequest(x, "/_emulate/seed", {
            users: [owner, friend],
            dm_conversations: [
              {
                participants: [owner.username, friend.username],
                generate: { count: history, interval_seconds: 60, text_prefix: "history" },
              },
            ],
            rate_limits: { endpoints: { getDirectMessagesEvents: readWindow } },
            webhook_crc_delivery: "control",
          });
          const emulator = <A>(schema: Schema.Codec<A>, path: string, payload?: unknown) =>
            emulatorRequest(x, path, payload).pipe(
              Effect.flatMap(Schema.decodeUnknownEffect(schema)),
            );
          const reads = emulator(Ledger, "/_emulate/ledger?limit=1000").pipe(
            Effect.map((ledger) =>
              ledger.entries
                .filter((entry) => entry.operationId === "getDirectMessagesEvents")
                .sort((a, b) => (a.timestamp < b.timestamp ? -1 : 1)),
            ),
          );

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
          const app = yield* deploy(manager, "X messages", files);
          yield* setAudience(app.id, { kind: "everyone" });
          yield* setSetting(manager, app.id, "X_CLIENT_SECRET", clientSecret);

          const registered = yield* api.request(manager, "POST", `${prefix}/oauth-clients`, {
            issuer: `${x}/2/oauth2/token`,
            clientId,
            clientSecret,
          });
          expect(registered.status, JSON.stringify(registered.body)).toBe(200);
          const client = (yield* body(Schema.Struct({ client: Created }), registered)).client;

          const connection = yield* Effect.flatMap(
            api.request(
              member,
              "POST",
              `/dashboard/api/apps-host/apps/${app.id}/accounts/x/connections`,
            ),
            (response) => {
              expect(response.status, JSON.stringify(response.body)).toBe(200);
              return body(Schema.Struct({ connection: Schema.String }), response);
            },
          );
          const started = yield* Effect.flatMap(
            api.request(
              member,
              "POST",
              `${prefix}/connections/${connection.connection}/oauth/start`,
              {
                method: "oauth",
                client: { id: client.id },
              },
            ),
            (response) => {
              expect(response.status, JSON.stringify(response.body)).toBe(200);
              return body(Started, response);
            },
          );
          const authorize = new URL(started.authorizationUrl);
          yield* emulatorRequest(x, "/_emulate/seed", {
            oauth_clients: [
              {
                client_id: clientId,
                client_secret: clientSecret,
                client_type: "confidential",
                name: "X messages",
                redirect_uris: [authorize.searchParams.get("redirect_uri") ?? ""],
              },
            ],
          });
          const appToken = yield* outbound(
            HttpClientRequest.post(`${x}/2/oauth2/token`).pipe(
              HttpClientRequest.basicAuth(clientId, clientSecret),
              HttpClientRequest.bodyUrlParams({ grant_type: "client_credentials" }),
            ),
          ).pipe(
            Effect.flatMap((response) => response.json),
            Effect.flatMap(Schema.decodeUnknownEffect(Token)),
          );
          yield* linkKey(manager, app.id, "xApp", appToken.access_token);
          const consent = new URLSearchParams({ user_id: owner.user_id });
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
            member,
            "POST",
            `${prefix}/connections/${connection.connection}/oauth/complete`,
            { callbackUrl },
          );
          expect(completed.status, JSON.stringify(completed.body)).toBe(200);

          const webhook = yield* until(
            outbound(
              HttpClientRequest.get(`${x}/2/webhooks`).pipe(
                HttpClientRequest.bearerToken(appToken.access_token),
              ),
            ).pipe(
              Effect.flatMap((response) => response.json),
              Effect.flatMap(Schema.decodeUnknownEffect(Webhooks)),
              Effect.flatMap((hooks) =>
                hooks.data.length === 1
                  ? Effect.succeed(hooks.data[0]!)
                  : Effect.fail("no webhook yet"),
              ),
            ),
          );
          const host = yield* appHost(app);
          const atApp = (
            path: string,
            send?: { readonly method: string; readonly body: string },
            headers = {},
          ) => appAddress(target.metadata.origin, host, path, headers, send);

          const challenge = yield* emulator(
            Challenge,
            `/_emulate/x/webhooks/${webhook.id}/challenge`,
          );
          const answered = yield* atApp(
            `/webhooks/x?crc_token=${encodeURIComponent(challenge.crc_token)}`,
          );
          expect(answered.status).toBe(200);
          const token = (JSON.parse(answered.text) as { response_token: string }).response_token;
          expect(challenge.expected_response_tokens).toContain(token);
          const reported = yield* emulator(
            Schema.Struct({ valid: Schema.Boolean }),
            `/_emulate/x/webhooks/${webhook.id}/challenge`,
            { response_token: token },
          );
          expect(reported.valid).toBe(true);

          const asMember = yield* agent(member, "member");
          const call = <A>(step: string, name: string, input: unknown, schema: Schema.Codec<A>) =>
            Effect.flatMap(
              asMember.tool(
                step,
                "call",
                { calls: { path: `tools[${JSON.stringify(app.slug)}].${name}`, input } },
                Called,
              ),
              (called) => Schema.decodeUnknownEffect(schema)(called.execution.value.value),
            );

          yield* call("List conversations", "list_conversations", {}, Schema.Array(Conversation));
          const firstReads = (yield* reads).length;
          yield* call("List again", "list_conversations", {}, Schema.Array(Conversation));
          yield* call(
            "Read the thread",
            "read_conversation",
            { conversation_id: "1001-2002", limit: 5 },
            Schema.Array(Message),
          );
          expect(yield* reads).toHaveLength(firstReads);

          const arrived = yield* emulator(Arrived, "/_emulate/x/dm/arrive", {
            to: owner.username,
            from: friend.username,
            text: "arrived on self-host",
          });
          const preview = yield* emulator(Previewed, "/_emulate/x/dm/preview-delivery", {
            dm_event_id: arrived.dm_event_id,
            for_user_id: owner.user_id,
          });
          for (const delivery of preview.deliveries) {
            const posted = yield* atApp(
              "/webhooks/x",
              { method: "POST", body: delivery.body },
              delivery.headers,
            );
            expect(posted.status).toBe(200);
          }
          const forged = yield* atApp(
            "/webhooks/x",
            { method: "POST", body: preview.deliveries[0]!.body.replace("arrived", "forged") },
            preview.deliveries[0]!.headers,
          );
          expect(forged.status).toBe(401);
          const thread = yield* call(
            "Read the delivered message",
            "read_conversation",
            { conversation_id: "1001-2002", limit: 1 },
            Schema.Array(Message),
          );
          expect(thread.map((message) => message.text)).toEqual(["arrived on self-host"]);
          expect(yield* reads).toHaveLength(firstReads);

          const startedAt = yield* Clock.currentTimeMillis;
          yield* call("Start the backfill", "start_backfill", {}, Status);
          const finished = yield* until(
            Effect.flatMap(call("Backfill status", "backfill_status", {}, Status), (now) =>
              now.state === "done" ? Effect.succeed(now) : Effect.fail("running"),
            ),
          );
          expect(finished.complete).toBe(true);
          const all = yield* reads;
          yield* evidence.json(
            "reads.json",
            all.map((entry) => ({
              at: entry.timestamp,
              status: entry.response.status,
              query: entry.query,
            })),
          );
          expect(
            all.map((entry) => entry.response.status).filter((status) => status !== 200),
          ).toEqual([]);
          const tokens = all.map((entry) =>
            new URLSearchParams(entry.query).get("pagination_token"),
          );
          expect(new Set(tokens).size).toBe(tokens.length);
          const perWindow = new Map<string, number>();
          for (const entry of all) {
            const reset = entry.response.headers["x-rate-limit-reset"] ?? "";
            perWindow.set(reset, (perWindow.get(reset) ?? 0) + 1);
          }
          expect(Math.max(...perWindow.values())).toBeLessThanOrEqual(readWindow.limit);
          const listed = yield* call(
            "List after the backfill",
            "list_conversations",
            {},
            Schema.Array(Conversation),
          );
          expect(
            listed.find((row) => row.conversation_id === "1001-2002")?.messages,
          ).toBeGreaterThanOrEqual(history);
          yield* evidence.json("backfill.json", { startedAt, finished });

          const big = yield* emulator(ArrivedWithMedia, "/_emulate/x/dm/arrive", {
            to: owner.username,
            from: friend.username,
            text: "a big video on self-host",
            attachment: { media_type: "video/mp4", bytes: mediaSize, stream: paced },
          });
          const bigPreview = yield* emulator(Previewed, "/_emulate/x/dm/preview-delivery", {
            dm_event_id: big.dm_event_id,
            for_user_id: owner.user_id,
          });
          for (const delivery of bigPreview.deliveries) {
            const posted = yield* atApp(
              "/webhooks/x",
              { method: "POST", body: delivery.body },
              delivery.headers,
            );
            expect(posted.status).toBe(200);
          }
          const key = big.media_keys[0]!;
          const progress: Array<{ readonly at: number; readonly received: number | null }> = [];
          const stored = yield* until(
            Effect.gen(function* () {
              const found = (yield* call(
                "Read the attachment's progress",
                "read_conversation",
                { conversation_id: "1001-2002", limit: 5 },
                Schema.Array(WithAttachments),
              ))
                .flatMap((message) => message.attachments)
                .find((one) => one.media_key === key);
              if (found === undefined) return yield* Effect.fail("not in the app's copy yet");
              const at = yield* Clock.currentTimeMillis;
              if (progress.at(-1)?.received !== found.received)
                progress.push({ at, received: found.received });
              if (!found.stored) return yield* Effect.fail("not stored yet");
              return found;
            }),
          );
          yield* evidence.json("download.json", { sizeMiB: mediaSize / MiB, paced, progress });
          expect(
            progress.filter(
              (seen) => seen.received !== null && seen.received > 0 && seen.received < mediaSize,
            ).length,
            JSON.stringify(progress),
          ).toBeGreaterThan(0);
          expect(stored).toMatchObject({ size: mediaSize, received: mediaSize });
          expect(stored.fnv1a, "the stored file is the bytes X sent").toBe(
            sentFnv1a(key, mediaSize, "video/mp4"),
          );
          const xServed = (yield* emulator(Ledger, "/_emulate/ledger?limit=1000")).entries.find(
            (entry) =>
              entry.path.startsWith("/2/dm_conversations/media/") && entry.path.includes(key),
          );
          expect(xServed, "X served the attachment once").toBeDefined();
          expectProgressWhileXSends(progress, Date.parse(xServed!.timestamp), paced, mediaSize);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 600_000 },
  );
});
