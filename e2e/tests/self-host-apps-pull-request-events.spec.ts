import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { eventFixtures, Granted, secrets } from "../support/events.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Target } from "../support/platform.ts";
import { eventApp, eventName, githubDeliveries, Seen } from "../support/pull-request-events.ts";
import { appAddress, selfHostAppsHostSetup } from "../support/self-host-apps.ts";

const HostedConnection = Schema.Struct({ connection: Schema.String });
const Called = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(true),
    value: Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
  }),
});
const Occurrence = Schema.fromJsonString(
  Schema.Struct({ eventId: Schema.String, name: Schema.String, data: Schema.Unknown }),
);

const QUIET = "5 seconds";

layer(HostedLive, { excludeTestServices: true })("Self-host webhook events", (it) => {
  it.effect(
    scenarios.selfHostAppsWebhookEvents.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const fixtures = yield* eventFixtures;
          const host = yield* selfHostAppsHostSetup;
          const { api, actors, prefix, deploy, setAudience, setSetting, startConnection } = host;
          const evidence = yield* Evidence;
          const target = yield* Target;
          const gh = yield* githubDeliveries;

          const app = yield* deploy(
            actors.owner,
            `Pull request events ${randomUUID().slice(0, 8)}`,
            yield* eventApp(gh.github),
          );
          yield* setAudience(app.id, { kind: "everyone" });
          yield* setSetting(actors.owner, app.id, "GITHUB_API_URL", gh.github);
          const link = (actor: typeof actors.owner, token: string) =>
            Effect.gen(function* () {
              const started = yield* startConnection(actor, app.id, "github");
              const { connection } = yield* Schema.decodeUnknownEffect(HostedConnection)(started);
              const linked = yield* api.request(
                actor,
                "POST",
                `${prefix}/connections/${connection}/submit`,
                { method: "token", label: "GitHub", fields: { token } },
              );
              expect(linked.status, JSON.stringify(linked.body)).toBe(200);
            });
          yield* link(actors.owner, gh.tokens.asha);
          yield* link(actors.member, gh.tokens.bo);
          const ashasHook = yield* gh.registered("asha");
          yield* gh.registered("bo");

          const subscriber = (actor: typeof actors.owner, label: string) =>
            Effect.gen(function* () {
              const agent = yield* host.agent(actor, label);
              yield* fixtures.ok(
                Granted,
                yield* fixtures.rpcAs(agent.key.key, "events/subscribe", {
                  name: `${app.slug}.${eventName}`,
                  arguments: { repository: "asha/web" },
                  delivery: {
                    mode: "webhook",
                    url: `${fixtures.callbackUrl}?variant=${label}`,
                    secret: secrets[0],
                  },
                  ttlMs: 60 * 60_000,
                }),
              );
              return agent;
            });
          const asha = yield* subscriber(actors.owner, "asha");
          yield* subscriber(actors.member, "bo");

          const appHost = yield* host.appHost(app);
          const deliver = (delivery: {
            readonly headers: Readonly<Record<string, string>>;
            readonly body: string;
          }) =>
            Effect.map(
              appAddress(
                target.metadata.origin,
                appHost,
                new URL(ashasHook.config.url).pathname,
                { ...delivery.headers, "content-length": String(Buffer.byteLength(delivery.body)) },
                { method: "POST", body: delivery.body },
              ),
              (answer) => answer.status,
            );

          const kept = yield* gh.opened("asha", ashasHook.id, "Faster search");
          expect(yield* deliver(kept), "GitHub's signed delivery is recorded").toBe(204);
          expect(
            yield* deliver(kept),
            "GitHub delivering the same delivery again is answered as delivered",
          ).toBe(204);
          const failed = yield* gh.opened("asha", ashasHook.id, "[fail] Broken build");
          expect(
            yield* deliver(failed),
            "a delivery whose transaction rolls back is answered 500, for GitHub to retry",
          ).toBe(500);

          yield* fixtures.awaitDeliveries((all) =>
            fixtures
              .events(all)
              .some(
                (delivery) =>
                  delivery.variant === "asha" &&
                  Schema.decodeUnknownOption(Occurrence)(delivery.body).pipe((decoded) =>
                    decoded._tag === "Some" ? decoded.value.eventId === kept.id : false,
                  ),
              ),
          );
          yield* Effect.sleep(QUIET);
          const received = fixtures.events(yield* fixtures.deliveries).flatMap((delivery) => {
            const decoded = Schema.decodeUnknownOption(Occurrence)(delivery.body);
            return decoded._tag === "None"
              ? []
              : [{ variant: delivery.variant, eventId: decoded.value.eventId }];
          });
          yield* evidence.json("deliveries.json", { kept: kept.id, failed: failed.id, received });
          const seen = (variant: string) =>
            received
              .filter((entry) => entry.variant === variant)
              .map((entry) => entry.eventId)
              .filter((id) => id === kept.id || id === failed.id);
          expect(
            seen("asha"),
            "Asha, whose GitHub account the delivery is for, receives its event once, and the rolled-back delivery's never",
          ).toEqual([kept.id]);
          expect(
            seen("bo"),
            "Bo, subscribed to the same repository with his own GitHub linked, receives none of Asha's events",
          ).toEqual([]);

          const rows = Schema.decodeUnknownSync(Seen)(
            (yield* asha.tool(
              "Asha lists her pull requests",
              "call",
              {
                calls: { path: `tools[${JSON.stringify(app.slug)}].my_pull_requests`, input: {} },
              },
              Called,
            )).execution.value.value,
          );
          yield* evidence.json("ashas-pull-requests.json", rows);
          expect(
            rows.map((row) => row.url),
            "the app kept one row for the delivery GitHub sent twice, and none for the rolled-back one",
          ).toEqual([kept.url]);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 300_000 },
  );
});
