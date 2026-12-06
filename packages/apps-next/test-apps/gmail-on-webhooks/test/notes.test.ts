import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { app } from "../index.ts";
import { gmailStandIn, type Mailbox } from "./gmail-stand-in.ts";

const mailbox = (): Mailbox => ({
  token: "token-u1",
  address: "ada@example.com",
  messages: [
    {
      id: "m1",
      threadId: "t1",
      from: "grace@example.com",
      to: "ada@example.com",
      subject: "Lunch on Friday",
      body: "Lunch?",
      labels: ["INBOX"],
    },
  ],
});

it.effect("keeps each member's notes on their emails", () =>
  Effect.gen(function* () {
    const box = mailbox();
    const gmail = yield* Testing.make(app, {
      http: gmailStandIn(box),
      tokens: { "gmail:u1": box.token },
      migrations: new URL("../migrations", import.meta.url),
    });
    const added = yield* gmail.callTool(
      "add_note",
      { messageId: "m1", text: "Book the place by the river" },
      { as: "u1" },
    );
    expect(added.structured).toMatchObject({ message_id: "m1", subject: "Lunch on Friday" });
    expect(
      (yield* gmail.callTool("list_notes", { messageId: "m1" }, { as: "u1" })).structured,
    ).toMatchObject([{ text: "Book the place by the river" }]);
    expect((yield* gmail.callTool("list_notes", {}, { as: "u2" })).structured).toEqual([]);
  }).pipe(Effect.scoped),
);
