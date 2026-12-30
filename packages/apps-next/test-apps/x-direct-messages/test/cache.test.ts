import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { friend, me, setup } from "./fixture.ts";

it.effect("reads come from the app's own copy: repeated reads ask X nothing", () =>
  Effect.gen(function* () {
    const { x, dms } = yield* setup();
    const first = yield* dms.callTool("list_conversations", {}, { as: "u1" });
    expect(first.isError, first.text).toBe(false);
    expect(first.structured).toEqual([
      {
        conversation_id: "1001-2002",
        participant_id: "2002",
        last_event_id: x.events[4]!.id,
        last_text: "message 4",
        last_at: x.events[4]!.createdAt,
        messages: 5,
      },
    ]);
    expect(x.reads("/2/dm_events")).toBe(1);
    expect(x.reads("/2/users/me")).toBe(1);
    const upstreamBefore = x.ledger.length;
    for (let round = 0; round < 3; round++) {
      yield* dms.callTool("list_conversations", {}, { as: "u1" });
      const thread = yield* dms.callTool(
        "read_conversation",
        { conversation_id: "1001-2002" },
        { as: "u1" },
      );
      expect((thread.structured as ReadonlyArray<{ text: string }>).map((m) => m.text)).toEqual([
        "message 0",
        "message 1",
        "message 2",
        "message 3",
        "message 4",
      ]);
    }
    expect(x.ledger.length).toBe(upstreamBefore);
  }).pipe(Effect.scoped),
);

it.effect("a member who has not linked X is told where to link it, and X is not asked", () =>
  Effect.gen(function* () {
    const { x, dms } = yield* setup();
    const call = yield* dms.callTool("list_conversations", {}, { as: "u2" });
    expect(call.isError).toBe(true);
    expect(call.text).toContain("x");
    expect(x.ledger).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("with nobody signed in only the public webhook answers, and X is not asked", () =>
  Effect.gen(function* () {
    const { x, dms } = yield* setup();
    const statuses = yield* Effect.forEach(
      ["/api/conversations", "/attachments/3_1", "/webhooks/x?crc_token=abc"],
      (path) => Effect.map(dms.fetch(path), (response) => response.status),
    );
    expect(statuses).toEqual([401, 401, 200]);
    expect(x.ledger).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("a sent message goes to X once and is read back from the copy", () =>
  Effect.gen(function* () {
    const { x, dms } = yield* setup();
    yield* dms.callTool("list_conversations", {}, { as: "u1" });
    x.clearLedger();
    const sent = yield* dms.callTool(
      "send_message",
      { participant_id: friend.id, text: "hello from the app" },
      { as: "u1" },
    );
    expect(sent.isError, sent.text).toBe(false);
    expect(sent.structured).toEqual({ conversation_id: "1001-2002", event_id: x.events[5]!.id });
    expect(x.ledger.map((entry) => `${entry.method} ${entry.path} ${entry.status}`)).toEqual([
      "POST /2/dm_conversations/with/2002/messages 201",
    ]);
    const thread = yield* dms.callTool(
      "read_conversation",
      { conversation_id: "1001-2002", limit: 2 },
      { as: "u1" },
    );
    expect(
      (thread.structured as ReadonlyArray<{ text: string; sender_id: string }>).map((m) => [
        m.sender_id,
        m.text,
      ]),
    ).toEqual([
      [friend.id, "message 4"],
      [me.id, "hello from the app"],
    ]);
    expect(x.ledger).toHaveLength(1);
  }).pipe(Effect.scoped),
);
