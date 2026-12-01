import { expect, layer } from "@effect/vitest";
import { Clock, Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { body } from "../support/api.ts";
import { McpClient } from "../support/mcp-client.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { eventFixtures, eventFixturesFor, Granted, secrets } from "../support/events.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { eventAppWithAccounts } from "../support/event-apps.ts";

const Called = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(true),
    value: Schema.Struct({ path: Schema.String, ok: Schema.Literal(true), value: Schema.Unknown }),
  }),
});
const Occurrence = Schema.fromJsonString(
  Schema.Struct({ eventId: Schema.String, name: Schema.String, data: Schema.Unknown }),
);
const App = Schema.Struct({ id: Schema.String, slug: Schema.String });
const Access = Schema.Struct({ revision: Schema.Unknown });

const PROMPT_MS = 6_500;
const QUIET = "8 seconds";
const Session = Schema.Struct({ user: Schema.Struct({ id: Schema.String }) });

layer(HostedLive, { excludeTestServices: true })("Cloud app events", (it) => {
  it.effect(
    scenarios.cloudAppsEventsIsolated.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const host = yield* selfHostAppsHostSetup;
          const { api, actors, deploy, setAudience, linkKey, agent, startConnection } = host;
          const evidence = yield* Evidence;
          const suffix = randomUUID().slice(0, 8);
          const name = `Isolated events ${suffix}`;

          const inA = yield* eventFixtures;
          const aApp = yield* deploy(actors.owner, name, eventAppWithAccounts("isolated-events"));
          yield* setAudience(aApp.id, { kind: "everyone" });
          yield* linkKey(actors.owner, aApp.id, "key", "a-owner-key");

          const other = yield* body(
            Schema.Struct({ id: Schema.String, slug: Schema.String }),
            yield* api.request(actors.member, "POST", "/api/auth/organization/create", {
              name: `Events isolation ${suffix}`,
              slug: `events-isolation-${suffix}`,
              keepCurrentActiveOrganization: true,
            }),
          );
          yield* Effect.addFinalizer(() =>
            Effect.ignore(api.request(actors.member, "DELETE", `/api/organizations/${other.id}`)),
          );
          const bPrefix = `/api/organizations/${other.id}`;
          const inB = yield* eventFixturesFor({
            organizationId: other.id,
            actor: (all) => all.member,
          });
          const bDeployed = yield* api.request(actors.member, "POST", `${bPrefix}/apps/deploy`, {
            name,
            files: eventAppWithAccounts("isolated-events"),
          });
          expect(bDeployed.status, JSON.stringify(bDeployed.body)).toBe(200);
          const bApp = yield* body(App, bDeployed);
          const bAccessPath = `${bPrefix}/apps/${bApp.id}/access`;
          const bAccess = yield* body(
            Access,
            yield* api.request(actors.member, "GET", bAccessPath),
          );
          const opened = yield* api.request(actors.member, "PATCH", bAccessPath, {
            revision: bAccess.revision,
            audience: { kind: "everyone" },
          });
          expect(opened.status, JSON.stringify(opened.body)).toBe(200);
          const { connection: bConnection } = yield* startConnection(actors.member, bApp.id, "key");
          const bLinked = yield* api.request(
            actors.member,
            "POST",
            `${bPrefix}/connections/${bConnection}/submit`,
            { method: "key", label: "b-member-key", fields: { api_key: "b-member-key" } },
          );
          expect(bLinked.status, JSON.stringify(bLinked.body)).toBe(200);
          yield* evidence.json("apps.json", { a: aApp, b: bApp });

          const subscriber = (
            fixtures: typeof inA,
            actor: typeof actors.owner,
            label: string,
            app: { readonly slug: string },
            organizationId: string,
          ) =>
            Effect.gen(function* () {
              const connected = yield* agent(actor, label, organizationId);
              yield* fixtures.ok(
                Granted,
                yield* fixtures.rpcAs(connected.key.key, "events/subscribe", {
                  name: `${app.slug}.issue.opened`,
                  arguments: { repo: "acme/api" },
                  delivery: {
                    mode: "webhook",
                    url: `${fixtures.callbackUrl}?variant=${label}`,
                    secret: secrets[0],
                  },
                  ttlMs: 60 * 60_000,
                }),
              );
              const announce = (id: string, number: number, member?: string) =>
                connected.tool(
                  `Announce ${id}`,
                  "call",
                  {
                    calls: {
                      path: `tools[${JSON.stringify(app.slug)}].announce`,
                      input: {
                        repo: "acme/api",
                        number,
                        title: `Issue ${number}`,
                        id,
                        ...(member === undefined ? {} : { member }),
                      },
                    },
                  },
                  Called,
                );
              return { announce };
            });
          const a = yield* subscriber(inA, actors.owner, "a", aApp, actors.organization.id);
          const b = yield* subscriber(inB, actors.member, "b", bApp, other.id);

          const repeated = `same-${suffix}`;
          const later = `later-${suffix}`;
          const fromB = `b-own-${suffix}`;
          const emittedAt = new Map<string, number>();
          const stamped = <A, E, R>(id: string, emit: Effect.Effect<A, E, R>) =>
            Effect.flatMap(Clock.currentTimeMillis, (at) => {
              if (!emittedAt.has(id)) emittedAt.set(id, at);
              return emit;
            });
          yield* stamped(repeated, a.announce(repeated, 1));
          yield* a.announce(repeated, 1);
          yield* Effect.sleep("3 seconds");
          yield* stamped(later, a.announce(later, 2));
          yield* stamped(fromB, b.announce(fromB, 3));

          const ids = (fixtures: typeof inA, all: Effect.Success<typeof inA.deliveries>) =>
            fixtures.events(all).flatMap((delivery) => {
              const decoded = Schema.decodeUnknownOption(Occurrence)(delivery.body);
              return decoded._tag === "None"
                ? []
                : [
                    {
                      variant: delivery.variant,
                      eventId: decoded.value.eventId,
                      sentAt: Number(delivery.timestamp) * 1000,
                    },
                  ];
            });
          yield* inA.awaitDeliveries(
            (all) => ids(inA, all).some((entry) => entry.eventId === later),
            30,
          );
          yield* inB.awaitDeliveries(
            (all) => ids(inB, all).some((entry) => entry.eventId === fromB),
            30,
          );
          yield* Effect.sleep(QUIET);
          const atA = ids(inA, yield* inA.deliveries);
          const atB = ids(inB, yield* inB.deliveries);
          yield* evidence.json("deliveries.json", { atA, atB, emittedAt: [...emittedAt] });
          const lateness = (entries: typeof atA, eventId: string) =>
            Math.max(
              ...entries
                .filter((entry) => entry.eventId === eventId)
                .map((entry) => entry.sentAt - (emittedAt.get(eventId) ?? Number.NaN)),
            );
          for (const [entries, eventId] of [
            [atA, repeated],
            [atA, later],
            [atB, fromB],
          ] as const)
            expect(
              lateness(entries, eventId),
              `${eventId} is sent within seconds of its emit: an app host's hand-over that failed would wait for its first retry, 15 s later`,
            ).toBeLessThanOrEqual(PROMPT_MS);

          expect(
            atA.filter((entry) => entry.eventId === repeated).length,
            "an event emitted twice with one id is one event, delivered once",
          ).toBe(1);
          expect(
            atA.map((entry) => entry.eventId).filter((id) => id === fromB),
            "nothing of organisation B's events reaches organisation A's subscriber",
          ).toEqual([]);
          expect(
            atB
              .map((entry) => entry.eventId)
              .filter((id) => id === repeated || id === later)
              .sort(),
            "nothing of organisation A's events reaches organisation B's subscriber",
          ).toEqual([]);
          expect(
            atB.map((entry) => entry.eventId).filter((id) => id === fromB),
            "organisation B's subscriber still receives its own organisation's event",
          ).toEqual([fromB]);

          yield* linkKey(actors.member, aApp.id, "key", "a-member-key");
          const memberSession = yield* body(
            Session,
            yield* api.request(actors.member, "GET", "/api/auth/get-session"),
          );
          yield* subscriber(inA, actors.member, "a-member", aApp, actors.organization.id);
          const forMember = `for-member-${suffix}`;
          const forEveryone = `for-everyone-${suffix}`;
          yield* stamped(forMember, a.announce(forMember, 4, memberSession.user.id));
          yield* stamped(forEveryone, a.announce(forEveryone, 5));
          yield* inA.awaitDeliveries(
            (all) =>
              ids(inA, all).filter((entry) => entry.eventId === forEveryone).length >= 2 &&
              ids(inA, all).some((entry) => entry.eventId === forMember),
            30,
          );
          yield* Effect.sleep(QUIET);
          const audience = ids(inA, yield* inA.deliveries).filter(
            (entry) => entry.eventId === forMember || entry.eventId === forEveryone,
          );
          yield* evidence.json("member-audience.json", { member: memberSession.user.id, audience });
          for (const eventId of [forMember, forEveryone])
            expect(
              lateness(audience, eventId),
              `${eventId} is sent within seconds of its emit`,
            ).toBeLessThanOrEqual(PROMPT_MS);
          const received = (eventId: string) =>
            audience
              .filter((entry) => entry.eventId === eventId)
              .map((entry) => entry.variant)
              .sort();
          expect(
            received(forMember),
            "an event emitted for one member reaches only that member's subscription",
          ).toEqual(["a-member"]);
          expect(
            received(forEveryone),
            "an event emitted for no member reaches every member's subscription, each once",
          ).toEqual(["a", "a-member"]);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 600_000 },
  );
});
