import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { body } from "../support/api.ts";
import { McpClient } from "../support/mcp-client.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { eventFixtures, Granted, secrets } from "../support/events.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { serverControl } from "../support/server-control.ts";
import { eventAppWithAccounts, eventAppWithoutAccounts } from "../support/event-apps.ts";

const Called = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(true),
    value: Schema.Struct({ path: Schema.String, ok: Schema.Literal(true), value: Schema.Unknown }),
  }),
});
const Rows = Schema.Struct({
  columns: Schema.Array(Schema.String),
  rows: Schema.Array(Schema.Array(Schema.Unknown)),
});
const Occurrence = Schema.fromJsonString(
  Schema.Struct({ eventId: Schema.String, name: Schema.String, data: Schema.Unknown }),
);

const QUIET = "5 seconds";

const eventSetup = Effect.gen(function* () {
  const host = yield* selfHostAppsHostSetup;
  const fixtures = yield* eventFixtures;
  const evidence = yield* Evidence;
  const subscriber = (
    actor: Parameters<typeof host.agent>[0],
    label: string,
    app: { slug: string },
  ) =>
    Effect.gen(function* () {
      const agent = yield* host.agent(actor, label);
      const subscribe = () =>
        fixtures.rpcAs(agent.key.key, "events/subscribe", {
          name: `${app.slug}.issue.opened`,
          arguments: { repo: "acme/api" },
          delivery: {
            mode: "webhook",
            url: `${fixtures.callbackUrl}?variant=${label}`,
            secret: secrets[0],
          },
          ttlMs: 60 * 60_000,
        });
      const subscription = yield* fixtures.ok(Granted, yield* subscribe());
      const announce = (
        id: string,
        number: number,
        repo = "acme/api",
        tool = "announce",
        member?: string,
      ) =>
        agent.tool(
          `Announce ${id}`,
          "call",
          {
            calls: {
              path: `tools[${JSON.stringify(app.slug)}].${tool}`,
              input: {
                repo,
                number,
                title: `Issue ${number}`,
                id,
                ...(member === undefined ? {} : { member }),
              },
            },
          },
          Called,
        );
      return { agent, subscription, subscribe, announce };
    });
  const received = Effect.map(fixtures.deliveries, (all) =>
    fixtures.events(all).flatMap((delivery) => {
      const decoded = Schema.decodeUnknownOption(Occurrence)(delivery.body);
      return decoded._tag === "None"
        ? []
        : [{ variant: delivery.variant, eventId: decoded.value.eventId }];
    }),
  );
  const awaitEvent = (variant: string, eventId: string) =>
    fixtures.awaitDeliveries((all) =>
      fixtures
        .events(all)
        .some(
          (delivery) =>
            delivery.variant === variant &&
            Schema.decodeUnknownOption(Occurrence)(delivery.body).pipe((decoded) =>
              decoded._tag === "Some" ? decoded.value.eventId === eventId : false,
            ),
        ),
    );
  const query = (app: string, sql: string) =>
    Effect.flatMap(
      host.api.request(host.actors.owner, "POST", `${host.prefix}/apps/${app}/records/query`, {
        sql,
      }),
      (response) =>
        Effect.map(body(Rows, response), (answer) =>
          answer.rows.map((row) =>
            Object.fromEntries(answer.columns.map((column, i) => [column, row[i]])),
          ),
        ),
    );
  return { ...fixtures, ...host, evidence, subscriber, received, awaitEvent, query };
});

layer(HostedLive, { excludeTestServices: true })("Self-host app events", (it) => {
  it.effect(
    scenarios.selfHostAppsEventSubscribedThroughPassThrough.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const {
            actors,
            deploy,
            linkKey,
            agent,
            rpcAs,
            rpcAt,
            ok,
            callbackUrl,
            awaitEvent,
            evidence,
          } = yield* eventSetup;
          const app = yield* deploy(
            actors.owner,
            `Pass-through events ${randomUUID().slice(0, 8)}`,
            eventAppWithAccounts("pass-through-events"),
          );
          yield* linkKey(actors.owner, app.id, "key", "owner-key");
          const subscriber = yield* agent(actors.owner, "pass-through");
          const delivery = {
            mode: "webhook",
            url: `${callbackUrl}?variant=pass-through`,
            secret: secrets[0],
          };
          const throughApp = yield* ok(
            Granted,
            yield* rpcAt(`/mcp/apps/${app.slug}`, subscriber.key.key, "events/subscribe", {
              name: "issue.opened",
              arguments: { repo: "acme/api" },
              delivery,
              ttlMs: 60 * 60_000,
            }),
          );
          const throughExecutor = yield* ok(
            Granted,
            yield* rpcAs(subscriber.key.key, "events/subscribe", {
              name: `${app.slug}.issue.opened`,
              arguments: { repo: "acme/api" },
              delivery,
              ttlMs: 60 * 60_000,
            }),
          );
          yield* evidence.json("pass-through-subscriptions", { throughApp, throughExecutor });
          expect(
            throughExecutor.id,
            "the same grant, address, event and arguments make one subscription on either endpoint",
          ).toBe(throughApp.id);
          const id = `pass-through-${randomUUID().slice(0, 8)}`;
          yield* subscriber.tool(
            `Announce ${id}`,
            "call",
            {
              calls: {
                path: `tools[${JSON.stringify(app.slug)}].announce`,
                input: { repo: "acme/api", number: 1, title: "Issue 1", id },
              },
            },
            Called,
          );
          yield* awaitEvent("pass-through", id);
          const unsubscribed = yield* rpcAt(
            `/mcp/apps/${app.slug}`,
            subscriber.key.key,
            "events/unsubscribe",
            { name: "issue.opened", arguments: { repo: "acme/api" }, delivery },
          );
          expect(
            JSON.stringify(unsubscribed),
            "unsubscribing through the app's endpoint ends it",
          ).not.toContain('"error"');
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    180_000,
  );

  it.effect(
    scenarios.selfHostAppsEventTypesListed.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { actors, deploy, agent, rpcAs, ok, evidence } = yield* eventSetup;
          const app = yield* deploy(
            actors.owner,
            `Listed events ${randomUUID().slice(0, 8)}`,
            eventAppWithoutAccounts("listed-events"),
          );
          const lister = yield* agent(actors.owner, "lister");
          const listed = yield* ok(
            Schema.Struct({
              events: Schema.Array(
                Schema.Struct({
                  name: Schema.String,
                  delivery: Schema.Array(Schema.String),
                  inputSchema: Schema.Unknown,
                  payloadSchema: Schema.Unknown,
                }),
              ),
            }),
            yield* rpcAs(lister.key.key, "events/list"),
          );
          yield* evidence.json("events-listed", listed);
          expect(listed.events[0]?.name, "Executor's own event stays first").toBe(
            "executor.app_event",
          );
          const own = listed.events.find((event) => event.name === `${app.slug}.issue.opened`);
          expect(own, "the app's event is listed by its own name").toBeDefined();
          expect(own?.delivery).toEqual(["webhook"]);
          expect(JSON.stringify(own?.inputSchema), "its filters are its input").toContain('"repo"');
          expect(own?.payloadSchema, "its payload is its data").toBeDefined();
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    120_000,
  );

  it.effect(
    scenarios.selfHostAppsEventToEveryone.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const {
            actors,
            deploy,
            setAudience,
            linkKey,
            subscriber,
            received,
            awaitEvent,
            evidence,
          } = yield* eventSetup;
          const app = yield* deploy(
            actors.owner,
            `Caller events ${randomUUID().slice(0, 8)}`,
            eventAppWithAccounts("caller-events"),
          );
          yield* setAudience(app.id, { kind: "everyone" });
          yield* linkKey(actors.owner, app.id, "key", "owner-key");
          yield* linkKey(actors.admin, app.id, "key", "admin-key");
          const owner = yield* subscriber(actors.owner, "owner", app);
          const admin = yield* subscriber(actors.admin, "admin", app);
          const fromAdmin = `admin-${randomUUID().slice(0, 8)}`;
          const fromOwner = `owner-${randomUUID().slice(0, 8)}`;
          yield* admin.announce(fromAdmin, 1);
          yield* owner.announce(fromOwner, 2);
          yield* awaitEvent("admin", fromAdmin);
          yield* awaitEvent("admin", fromOwner);
          yield* awaitEvent("owner", fromOwner);
          yield* awaitEvent("owner", fromAdmin);
          const all = yield* received;
          yield* evidence.json("deliveries.json", all);
          const seen = (variant: string) =>
            all
              .filter((entry) => entry.variant === variant)
              .map((entry) => entry.eventId)
              .filter((id) => id === fromAdmin || id === fromOwner)
              .sort();
          const both = [fromAdmin, fromOwner].sort();
          expect(seen("admin"), "the admin receives both events, each once").toEqual(both);
          expect(seen("owner"), "the owner receives both events, each once").toEqual(both);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 240_000 },
  );

  it.effect(
    scenarios.selfHostAppsEventNoAccountDelivered.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { actors, deploy, subscriber, received, awaitEvent, query, evidence } =
            yield* eventSetup;
          const app = yield* deploy(
            actors.owner,
            `Account-less events ${randomUUID().slice(0, 8)}`,
            eventAppWithoutAccounts("accountless-events"),
          );
          const owner = yield* subscriber(actors.owner, "owner", app);
          const id = `delivered-${randomUUID().slice(0, 8)}`;
          yield* owner.announce(id, 3);
          yield* awaitEvent("owner", id);
          const all = yield* received;
          yield* evidence.json("deliveries.json", all);
          expect(
            all.filter((entry) => entry.eventId === id).length,
            "the event reaches the subscription once",
          ).toBe(1);
          const lines = yield* query(
            app.id,
            `SELECT json_extract(l.value, '$.message[0]') AS message
              FROM records_traces t, json_each(t.logs) l
              WHERE json_extract(l.value, '$.message[0]') LIKE 'Executor did not record the event%'`,
          );
          yield* evidence.json("refusal-lines.json", lines);
          expect(lines, "and the app's records hold no refusal of it").toEqual([]);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 240_000 },
  );

  it.effect(
    scenarios.selfHostAppsEventRolledBackOrFiltered.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { actors, deploy, linkKey, subscriber, received, awaitEvent, evidence } =
            yield* eventSetup;
          const app = yield* deploy(
            actors.owner,
            `Kept events ${randomUUID().slice(0, 8)}`,
            eventAppWithAccounts("kept-events"),
          );
          yield* linkKey(actors.owner, app.id, "key", "owner-key");
          const owner = yield* subscriber(actors.owner, "owner", app);
          const suffix = randomUUID().slice(0, 8);
          const rolledBack = `rolled-back-${suffix}`;
          const elsewhere = `elsewhere-${suffix}`;
          const kept = `kept-${suffix}`;
          yield* owner.announce(rolledBack, 4, "acme/api", "announce_rolled_back");
          yield* owner.announce(elsewhere, 5, "acme/web");
          yield* owner.announce(kept, 6);
          yield* awaitEvent("owner", kept);
          yield* Effect.sleep(QUIET);
          const all = yield* received;
          yield* evidence.json("deliveries.json", all);
          expect(
            all
              .map((entry) => entry.eventId)
              .filter((id) => id === rolledBack || id === elsewhere || id === kept),
            "only the event that was kept and matches the subscription's repo arrives",
          ).toEqual([kept]);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 240_000 },
  );

  it.effect(
    scenarios.selfHostAppsEventAccessLost.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { actors, deploy, setAudience, linkKey, subscriber, awaitEvent, refused } =
            yield* eventSetup;
          const app = yield* deploy(
            actors.owner,
            `Access events ${randomUUID().slice(0, 8)}`,
            eventAppWithAccounts("access-events"),
          );
          yield* setAudience(app.id, { kind: "everyone" });
          yield* linkKey(actors.admin, app.id, "key", "admin-key");
          const admin = yield* subscriber(actors.admin, "admin", app);
          const before = `before-${randomUUID().slice(0, 8)}`;
          yield* admin.announce(before, 7);
          yield* awaitEvent("admin", before);
          yield* setAudience(app.id, { kind: "private" });
          expect(
            yield* refused(yield* admin.subscribe()),
            "a refresh by a member who may no longer use the app is refused as an unknown event",
          ).toMatchObject({ code: -32011, data: { kind: "event" } });
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 240_000 },
  );

  it.effect(
    scenarios.selfHostAppsEventDeferredWhileOff.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const {
            actors,
            deploy,
            subscriber,
            deliveries,
            callReceiver,
            awaitDeliveries,
            evidence,
          } = yield* eventSetup;
          const app = yield* deploy(
            actors.owner,
            `Deferred events ${randomUUID().slice(0, 8)}`,
            eventAppWithoutAccounts("deferred-events"),
          );
          const owner = yield* subscriber(actors.owner, "owner", app);
          const answered = yield* callReceiver("respond", "mutation", {
            statuses: { list: "503" },
          });
          expect(answered.status, JSON.stringify(answered.body)).toBe(200);
          const id = `deferred-${randomUUID().slice(0, 8)}`;
          const ofEvent = (
            all: ReadonlyArray<{
              readonly kind: string;
              readonly body: string;
              readonly status: number;
            }>,
          ) => all.filter((delivery) => delivery.kind === "event" && delivery.body.includes(id));
          yield* owner.announce(id, 9);
          yield* awaitDeliveries((all) => ofEvent(all).length >= 1);
          const switchTo = (value: "true" | "false") =>
            Effect.gen(function* () {
              yield* serverControl("stop");
              yield* serverControl("environment", 200, { EXECUTOR_APPS_PLATFORM: value });
              yield* serverControl("start");
            });
          yield* switchTo("false");
          yield* Effect.sleep("15 seconds");
          const whileOff = ofEvent(yield* deliveries);
          yield* evidence.json("deliveries-while-off.json", whileOff);
          expect(
            whileOff.map((delivery) => delivery.status),
            "with new-format apps off, the queued retry is not sent; only the first, refused delivery exists",
          ).toEqual([503]);
          yield* switchTo("true");
          const after = yield* awaitDeliveries(
            (all) => ofEvent(all).some((delivery) => delivery.status === 200),
            60,
          );
          yield* evidence.json("deliveries-after-on.json", ofEvent(after));
          expect(
            ofEvent(after).map((delivery) => delivery.status),
            "with them on again, the kept event is delivered",
          ).toEqual([503, 200]);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 300_000 },
  );

  it.effect(
    scenarios.selfHostAppsEventDeferredPastRetention.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const {
            actors,
            deploy,
            subscriber,
            deliveries,
            callReceiver,
            awaitDeliveries,
            evidence,
          } = yield* eventSetup;
          const app = yield* deploy(
            actors.owner,
            `Deferred past retention ${randomUUID().slice(0, 8)}`,
            eventAppWithoutAccounts("deferred-long-events"),
          );
          const owner = yield* subscriber(actors.owner, "owner", app);
          const answered = yield* callReceiver("respond", "mutation", {
            statuses: { list: "503" },
          });
          expect(answered.status, JSON.stringify(answered.body)).toBe(200);
          const id = `deferred-long-${randomUUID().slice(0, 8)}`;
          const ofEvent = (
            all: ReadonlyArray<{
              readonly kind: string;
              readonly body: string;
              readonly status: number;
            }>,
          ) => all.filter((delivery) => delivery.kind === "event" && delivery.body.includes(id));
          yield* owner.announce(id, 9);
          yield* awaitDeliveries((all) => ofEvent(all).length >= 1);
          const switchTo = (value: "true" | "false") =>
            Effect.gen(function* () {
              yield* serverControl("stop");
              yield* serverControl("environment", 200, { EXECUTOR_APPS_PLATFORM: value });
              yield* serverControl("start");
            });
          yield* switchTo("false");
          yield* Effect.sleep("90 seconds");
          const whileOff = ofEvent(yield* deliveries);
          yield* evidence.json("deliveries-while-off.json", whileOff);
          expect(
            whileOff.map((delivery) => delivery.status),
            "with new-format apps off for longer than events are kept, the queued retry is not sent",
          ).toEqual([503]);
          yield* switchTo("true");
          const after = yield* awaitDeliveries(
            (all) => ofEvent(all).some((delivery) => delivery.status === 200),
            60,
          );
          yield* evidence.json("deliveries-after-on.json", ofEvent(after));
          expect(
            ofEvent(after).map((delivery) => delivery.status),
            "and once they are on again it is still delivered, not dropped as expired",
          ).toEqual([503, 200]);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 300_000 },
  );

  it.effect(
    scenarios.selfHostAppsEventForMember.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const {
            actors,
            deploy,
            setAudience,
            subscriber,
            received,
            awaitEvent,
            userOf,
            evidence,
          } = yield* eventSetup;
          const app = yield* deploy(
            actors.owner,
            `Member events ${randomUUID().slice(0, 8)}`,
            eventAppWithoutAccounts("member-events"),
          );
          yield* setAudience(app.id, { kind: "everyone" });
          const owner = yield* subscriber(actors.owner, "owner", app);
          yield* subscriber(actors.admin, "admin", app);
          const adminUser = yield* userOf(actors.admin);
          const forAdmin = `for-admin-${randomUUID().slice(0, 8)}`;
          const forEveryone = `for-everyone-${randomUUID().slice(0, 8)}`;
          yield* owner.announce(forAdmin, 11, "acme/api", "announce", adminUser.id);
          yield* owner.announce(forEveryone, 12);
          yield* awaitEvent("admin", forAdmin);
          yield* awaitEvent("admin", forEveryone);
          yield* awaitEvent("owner", forEveryone);
          yield* Effect.sleep(QUIET);
          const all = yield* received;
          yield* evidence.json("deliveries.json", all);
          const seen = (variant: string) =>
            all
              .filter((entry) => entry.variant === variant)
              .map((entry) => entry.eventId)
              .filter((id) => id === forAdmin || id === forEveryone)
              .sort();
          expect(
            seen("admin"),
            "the member the event names receives it, and the event for no one in particular, each once",
          ).toEqual([forAdmin, forEveryone].sort());
          expect(
            seen("owner"),
            "the other member, who made the call, receives only the event for no one in particular",
          ).toEqual([forEveryone]);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 240_000 },
  );

  it.effect(
    scenarios.selfHostAppsEventMemberOutsideRefused.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { actors, deploy, subscriber, received, query, evidence } = yield* eventSetup;
          const app = yield* deploy(
            actors.owner,
            `Outside member events ${randomUUID().slice(0, 8)}`,
            eventAppWithoutAccounts("outside-member-events"),
          );
          const owner = yield* subscriber(actors.owner, "owner", app);
          const id = `outside-${randomUUID().slice(0, 8)}`;
          const outsider = `user_not_a_member_${randomUUID().slice(0, 8)}`;
          yield* owner.announce(id, 13, "acme/api", "announce", outsider);
          const wanted = `Executor did not record the event issue.opened (id ${id}): the member it names (${outsider}) is not in the app's organisation or may not use the app, so it is delivered to no one`;
          const sql = `SELECT json_extract(l.value, '$.message[0]') AS message,
            json_extract(l.value, '$.level') AS level
            FROM records_traces t, json_each(t.logs) l
            WHERE json_extract(l.value, '$.message[0]') LIKE 'Executor did not record the event%'`;
          let lines = yield* query(app.id, sql);
          for (
            let attempt = 1;
            attempt < 30 && !lines.some((line) => line.message === wanted);
            attempt++
          ) {
            yield* Effect.sleep("1 second");
            lines = yield* query(app.id, sql);
          }
          yield* evidence.json("refusal-lines.json", lines);
          expect(
            lines,
            "the refusal is written to the app's records with its reason",
          ).toContainEqual({ message: wanted, level: "Error" });
          yield* Effect.sleep(QUIET);
          const all = yield* received;
          yield* evidence.json("deliveries.json", all);
          expect(
            all.filter((entry) => entry.eventId === id),
            "and it reaches no subscription, not widened to everyone",
          ).toEqual([]);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 240_000 },
  );

  it.effect(
    scenarios.selfHostAppsEventMemberLostAccess.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const {
            actors,
            deploy,
            setAudience,
            subscriber,
            deliveries,
            callReceiver,
            awaitDeliveries,
            userOf,
            evidence,
          } = yield* eventSetup;
          const app = yield* deploy(
            actors.owner,
            `Lost access events ${randomUUID().slice(0, 8)}`,
            eventAppWithoutAccounts("lost-access-events"),
          );
          yield* setAudience(app.id, { kind: "everyone" });
          const owner = yield* subscriber(actors.owner, "owner", app);
          yield* subscriber(actors.admin, "admin", app);
          const adminUser = yield* userOf(actors.admin);
          const answered = yield* callReceiver("respond", "mutation", {
            statuses: { list: "503" },
          });
          expect(answered.status, JSON.stringify(answered.body)).toBe(200);
          const id = `lost-access-${randomUUID().slice(0, 8)}`;
          const ofEvent = (
            all: ReadonlyArray<{
              readonly kind: string;
              readonly body: string;
              readonly status: number;
            }>,
          ) => all.filter((delivery) => delivery.kind === "event" && delivery.body.includes(id));
          yield* owner.announce(id, 14, "acme/api", "announce", adminUser.id);
          yield* awaitDeliveries((all) => ofEvent(all).length >= 1);
          yield* setAudience(app.id, { kind: "private" });
          yield* Effect.sleep("25 seconds");
          const all = ofEvent(yield* deliveries);
          yield* evidence.json("deliveries.json", all);
          expect(
            all.map((delivery) => delivery.status),
            "once the member it was for may no longer use the app, its retry is not delivered to them",
          ).toEqual([503]);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 240_000 },
  );
});
