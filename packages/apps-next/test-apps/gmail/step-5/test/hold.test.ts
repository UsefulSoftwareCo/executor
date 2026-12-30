import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { heldMessageId } from "../hold.ts";
import { app } from "../index.ts";
import { gmailStandIn, type Mailbox } from "./gmail-stand-in.ts";

const mailbox = (): Mailbox => ({ token: "token-u1", address: "ada@example.com", messages: [] });

const mail = (subject: string) => ({ to: "grace@example.com", subject, body: "Hello" });

it.effect("holds a send for the configured time, and a cancelled one never goes", () =>
  Effect.gen(function* () {
    const box = mailbox();
    const gmail = yield* Testing.make(app, {
      http: gmailStandIn(box),
      tokens: { "gmail:u1": box.token },
      settings: { SEND_HOLD: "10 seconds" },
    });
    const kept = (yield* gmail.callTool("send_mail", mail("Kept"), { as: "u1" })).structured as {
      holdId: string;
    };
    const dropped = (yield* gmail.callTool("send_mail", mail("Dropped"), { as: "u1" }))
      .structured as { holdId: string };

    yield* gmail.advance("5 seconds");
    expect(box.messages).toEqual([]);
    const cancelled = yield* gmail.callTool(
      "cancel_send",
      { holdId: dropped.holdId },
      { as: "u1" },
    );
    expect(cancelled.structured).toMatchObject({ state: "cancelling", subject: "Dropped" });
    yield* gmail.settle;
    expect(
      (yield* gmail.callTool("cancel_send", { holdId: kept.holdId }, { as: "u2" })).isError,
    ).toBe(true);

    yield* gmail.advance("6 seconds");
    expect(box.messages.map((message) => message.subject)).toEqual(["Kept"]);
    const listed = yield* gmail.callTool("held_sends", {}, { as: "u1" });
    expect(listed.structured).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ subject: "Kept", state: "sent" }),
        expect.objectContaining({ subject: "Dropped", state: "cancelled" }),
      ]),
    );
    const late = yield* gmail.callTool("cancel_send", { holdId: kept.holdId }, { as: "u1" });
    expect(late.structured).toMatchObject({ state: "sent" });
  }).pipe(Effect.scoped),
);

it.effect(
  "a send Gmail already took for this hold, before the app lost its answer, is not sent again",
  () =>
    Effect.gen(function* () {
      const box = mailbox();
      const gmail = yield* Testing.make(app, {
        http: gmailStandIn(box),
        tokens: { "gmail:u1": box.token },
        settings: { SEND_HOLD: "10 seconds" },
      });
      const held = (yield* gmail.callTool("send_mail", mail("Once"), { as: "u1" })).structured as {
        holdId: string;
      };
      box.messages.push({
        id: "sent-earlier",
        threadId: "sent-earlier",
        from: box.address,
        to: "grace@example.com",
        subject: "Once",
        body: "Hello",
        headers: { "Message-ID": `<${heldMessageId(held.holdId)}>` },
        labels: ["SENT"],
      });
      yield* gmail.advance("11 seconds");
      expect(
        box.messages.map((message) => message.id),
        "the hold finds its own message in Sent and does not post it again",
      ).toEqual(["sent-earlier"]);
      expect((yield* gmail.callTool("held_sends", {}, { as: "u1" })).structured).toEqual([
        expect.objectContaining({ holdId: held.holdId, state: "sent", sentId: "sent-earlier" }),
      ]);
    }).pipe(Effect.scoped),
);

it.effect(
  "a sent or cancelled email keeps its state once the platform has cleared its ended run",
  () =>
    Effect.gen(function* () {
      const box = mailbox();
      const gmail = yield* Testing.make(app, {
        http: gmailStandIn(box),
        tokens: { "gmail:u1": box.token },
        settings: { SEND_HOLD: "10 seconds" },
      });
      const sent = (yield* gmail.callTool("send_mail", mail("Sent"), { as: "u1" })).structured as {
        holdId: string;
      };
      const dropped = (yield* gmail.callTool("send_mail", mail("Dropped"), { as: "u1" }))
        .structured as { holdId: string };
      yield* gmail.advance("5 seconds");
      yield* gmail.callTool("cancel_send", { holdId: dropped.holdId }, { as: "u1" });
      yield* gmail.advance("6 seconds");
      const before = (yield* gmail.callTool("held_sends", {}, { as: "u1" })).structured;
      expect(before).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ subject: "Sent", state: "sent" }),
          expect.objectContaining({ subject: "Dropped", state: "cancelled" }),
        ]),
      );
      for (const holdId of [sent.holdId, dropped.holdId]) {
        yield* gmail.sql`DELETE FROM cluster_replies WHERE request_id IN (
        SELECT id FROM cluster_messages WHERE entity_id = ${holdId})`;
        yield* gmail.sql`DELETE FROM cluster_messages WHERE entity_id = ${holdId}`;
      }
      expect(
        (yield* gmail.callTool("held_sends", {}, { as: "u1" })).structured,
        "what the member reads does not change when the run's own rows are cleared",
      ).toEqual(before);
    }).pipe(Effect.scoped),
);

it.effect(
  "a hold that finished more than 90 days ago is forgotten, and one still waiting is kept",
  () =>
    Effect.gen(function* () {
      const box = mailbox();
      const gmail = yield* Testing.make(app, {
        http: gmailStandIn(box),
        tokens: { "gmail:u1": box.token },
        settings: { SEND_HOLD: "10 seconds" },
      });
      const old = (yield* gmail.callTool("send_mail", mail("Old"), { as: "u1" })).structured as {
        holdId: string;
      };
      yield* gmail.advance("11 seconds");
      const waiting = (yield* gmail.callTool("send_mail", mail("Waiting"), { as: "u1" }))
        .structured as { holdId: string };
      const stored = `held:u1:${old.holdId}`;
      const rows = yield* gmail.sql<{ value: Uint8Array | string }>`
      SELECT value FROM apps_key_value WHERE id = ${stored}`;
      expect(rows, "the finished hold is kept with its outcome").toHaveLength(1);
      const text =
        typeof rows[0]!.value === "string"
          ? rows[0]!.value
          : new TextDecoder().decode(rows[0]!.value);
      const kept = JSON.parse(text) as { outcome?: { finishedAt: number } };
      expect(kept.outcome, "the outcome is stored with the hold").toBeDefined();
      const aged = JSON.stringify({
        ...kept,
        outcome: { ...kept.outcome, finishedAt: kept.outcome!.finishedAt - 91 * 86_400_000 },
      });
      yield* gmail.sql`UPDATE apps_key_value SET value = ${new TextEncoder().encode(aged)} WHERE id = ${stored}`;
      expect((yield* gmail.callTool("held_sends", {}, { as: "u1" })).structured).toEqual([
        expect.objectContaining({ holdId: waiting.holdId, state: "held" }),
      ]);
      expect(
        yield* gmail.sql`SELECT id FROM apps_key_value WHERE id = ${stored}`,
        "the old hold's key is removed, so the set of keys does not grow without end",
      ).toEqual([]);
    }).pipe(Effect.scoped),
);
