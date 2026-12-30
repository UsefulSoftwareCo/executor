import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { friend, me, setup, texts } from "./fixture.ts";

const post = (body: string, headers: Record<string, string>) => ({
  init: { method: "POST", body, headers },
});

it.effect("answers X's challenge with the client secret's signature", () =>
  Effect.gen(function* () {
    const { x, dms } = yield* setup();
    const response = yield* dms.fetch("/webhooks/x?crc_token=challenge-123");
    expect(response.status).toBe(200);
    expect(yield* Effect.promise(() => response.json())).toEqual({
      response_token: yield* x.crcResponse("challenge-123"),
    });
    expect((yield* dms.fetch("/webhooks/x")).status).toBe(400);
  }).pipe(Effect.scoped),
);

it.effect("a signed delivery updates the copy with no agent and no X request", () =>
  Effect.gen(function* () {
    const { x, dms } = yield* setup();
    yield* dms.callTool("list_conversations", {}, { as: "u1" });
    x.clearLedger();
    const arrived = x.addMessage({
      from: friend.id,
      to: me.id,
      text: "arrived by webhook",
      createdAt: "2026-11-26T09:30:00.000Z",
    });
    const delivery = yield* x.delivery(arrived, me.id);
    const response = yield* dms.fetch("/webhooks/x", post(delivery.body, delivery.headers));
    expect(response.status).toBe(200);
    const thread = yield* dms.callTool(
      "read_conversation",
      { conversation_id: "1001-2002", limit: 2 },
      { as: "u1" },
    );
    expect(texts(thread.structured)).toEqual(["message 4", "arrived by webhook"]);
    expect(x.ledger).toEqual([]);
    const again = yield* dms.fetch("/webhooks/x", post(delivery.body, delivery.headers));
    expect(again.status).toBe(200);
    const listed = yield* dms.callTool("list_conversations", {}, { as: "u1" });
    expect(listed.structured).toMatchObject([{ last_text: "arrived by webhook", messages: 6 }]);
  }).pipe(Effect.scoped),
);

it.effect("refuses a delivery whose signature is missing, wrong, or from another secret", () =>
  Effect.gen(function* () {
    const { x, dms } = yield* setup();
    yield* dms.callTool("list_conversations", {}, { as: "u1" });
    const forged = x.addMessage({
      from: friend.id,
      to: me.id,
      text: "forged",
      createdAt: "2026-11-26T09:31:00.000Z",
    });
    const delivery = yield* x.delivery(forged, me.id);
    const tampered = delivery.body.replace("forged", "tampered");
    const attempts = [
      { "content-type": "application/json" },
      { ...delivery.headers, "x-twitter-webhooks-signature-oauth2": "sha256=AAAA" },
      delivery.headers,
    ];
    const statuses: Array<number> = [];
    for (const [index, headers] of attempts.entries())
      statuses.push(
        (yield* dms.fetch("/webhooks/x", post(index === 2 ? tampered : delivery.body, headers)))
          .status,
      );
    expect(statuses).toEqual([401, 401, 401]);
    const thread = yield* dms.callTool(
      "read_conversation",
      { conversation_id: "1001-2002" },
      { as: "u1" },
    );
    expect(texts(thread.structured)).not.toContain("forged");
    expect(texts(thread.structured)).not.toContain("tampered");
  }).pipe(Effect.scoped),
);

it.effect(
  "linking X registers the app's webhook once and subscribes the member; a deploy's re-run adds nothing; unlinking removes the subscriptions",
  () =>
    Effect.gen(function* () {
      const { x, dms } = yield* setup();
      yield* dms.link("x:u1", { externalId: me.id });
      expect(x.webhooks.map((hook) => hook.url)).toEqual(["https://x-dms.apps.example/webhooks/x"]);
      const linked = yield* dms.callTool("sync_status", {}, { as: "u1" });
      expect(linked.structured).toMatchObject({
        mode: "webhook",
        webhook_url: "https://x-dms.apps.example/webhooks/x",
      });
      expect(
        [...x.subscriptions.values()].map((sub) => [sub.eventType, sub.userId]).sort(),
      ).toEqual([
        ["dm.received", me.id],
        ["dm.sent", me.id],
      ]);
      yield* dms.link("x:u1", { externalId: me.id, cause: "deploy" });
      expect(x.webhooks).toHaveLength(1);
      expect(x.subscriptions.size).toBe(2);
      expect(
        x.ledger.filter((entry) => entry.method === "POST").map((entry) => entry.path),
      ).toEqual(["/2/webhooks", "/2/activity/subscriptions", "/2/activity/subscriptions"]);
      yield* dms.unlink("x:u1");
      expect(x.subscriptions.size).toBe(0);
      expect(x.ledger.filter((entry) => entry.method === "DELETE")).toHaveLength(2);
    }).pipe(Effect.scoped),
);

it.effect(
  "a host X cannot reach: the link completes, the member is told, and new messages arrive by reading X every minute",
  () =>
    Effect.gen(function* () {
      const { x, dms } = yield* setup({ appUrl: "http://app-1.localhost:4655" });
      yield* dms.link("x:u1", { externalId: me.id });
      expect(x.webhooks).toEqual([]);
      expect(x.subscriptions.size).toBe(0);
      const status = yield* dms.callTool("sync_status", {}, { as: "u1" });
      expect(status.structured).toMatchObject({
        mode: "polling",
        every: "1 minute",
        webhook_url: "http://app-1.localhost:4655/webhooks/x",
      });
      expect(JSON.stringify(status.structured)).toContain("must use https");

      yield* dms.callTool("list_conversations", {}, { as: "u1" });
      const readsBefore = x.reads("/2/dm_events");
      x.addMessage({
        from: friend.id,
        to: me.id,
        text: "arrived while X could not reach this host",
        createdAt: "2026-11-26T09:00:30.000Z",
      });
      yield* dms.advance("1 minute");
      const thread = yield* dms.callTool(
        "read_conversation",
        { conversation_id: "1001-2002", limit: 1 },
        { as: "u1" },
      );
      expect(texts(thread.structured)).toEqual(["arrived while X could not reach this host"]);
      expect(x.reads("/2/dm_events")).toBe(readsBefore + 1);
      const polled = yield* dms.callTool("sync_status", {}, { as: "u1" });
      expect(polled.structured).toMatchObject({ mode: "polling", last_poll_error: null });
    }).pipe(Effect.scoped),
);

it.effect(
  "when X is down while a member links, the link hook fails so Executor retries it, the member's record says why, and the next attempt subscribes",
  () =>
    Effect.gen(function* () {
      const { x, dms } = yield* setup();
      x.unavailable.add("POST /2/webhooks");
      const failed = yield* Effect.exit(dms.link("x:u1", { externalId: me.id }));
      expect(failed._tag).toBe("Failure");
      const waiting = yield* dms.callTool("sync_status", {}, { as: "u1" });
      expect(waiting.structured).toMatchObject({
        mode: "waiting",
        every: null,
        webhook_url: "https://x-dms.apps.example/webhooks/x",
      });
      expect(JSON.stringify(waiting.structured)).toContain("Setting up X's delivery failed");
      expect(JSON.stringify(waiting.structured)).toContain("503");
      yield* dms.advance("1 minute");
      expect(x.reads("/2/dm_events")).toBe(0);

      x.unavailable.clear();
      yield* dms.link("x:u1", { externalId: me.id });
      expect(x.subscriptions.size).toBe(2);
      const subscribed = yield* dms.callTool("sync_status", {}, { as: "u1" });
      expect(subscribed.structured).toMatchObject({ mode: "webhook", reason: null });
    }).pipe(Effect.scoped),
);

it.effect(
  "when X cannot reach the webhook at link, the member is polled meanwhile and the hook fails so Executor asks again; once X reaches it, the retry subscribes and polling stops",
  () =>
    Effect.gen(function* () {
      const { x, dms } = yield* setup();
      x.challenge.answered = false;
      const failed = yield* Effect.exit(dms.link("x:u1", { externalId: me.id }));
      expect(failed._tag).toBe("Failure");
      const polling = yield* dms.callTool("sync_status", {}, { as: "u1" });
      expect(polling.structured).toMatchObject({
        mode: "polling",
        every: "1 minute",
        webhook_url: "https://x-dms.apps.example/webhooks/x",
      });
      expect(JSON.stringify(polling.structured)).toContain("CrcValidationFailed");
      expect(JSON.stringify(polling.structured)).toContain("asks X again");
      yield* dms.callTool("list_conversations", {}, { as: "u1" });
      const readsBefore = x.reads("/2/dm_events");
      yield* dms.advance("1 minute");
      expect(x.reads("/2/dm_events")).toBe(readsBefore + 1);

      x.challenge.answered = true;
      yield* dms.link("x:u1", { externalId: me.id });
      expect(x.subscriptions.size).toBe(2);
      const subscribed = yield* dms.callTool("sync_status", {}, { as: "u1" });
      expect(subscribed.structured).toMatchObject({ mode: "webhook", reason: null });
      const readsAfter = x.reads("/2/dm_events");
      yield* dms.advance("1 minute");
      expect(x.reads("/2/dm_events")).toBe(readsAfter);
    }).pipe(Effect.scoped),
);

it.effect("a member whose webhook is registered is not polled", () =>
  Effect.gen(function* () {
    const { x, dms } = yield* setup();
    yield* dms.link("x:u1", { externalId: me.id });
    expect((yield* dms.callTool("sync_status", {}, { as: "u1" })).structured).toMatchObject({
      mode: "webhook",
      every: null,
    });
    const readsBefore = x.reads("/2/dm_events");
    yield* dms.advance("3 minutes");
    expect(x.reads("/2/dm_events")).toBe(readsBefore);
  }).pipe(Effect.scoped),
);
