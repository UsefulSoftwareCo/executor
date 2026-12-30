import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { app } from "../index.ts";
import { gmailStandIn, type Mailbox } from "./gmail-stand-in.ts";

const inbox = (): Mailbox => ({
  token: "token-u1",
  address: "ada@example.com",
  messages: [
    {
      id: "m1",
      threadId: "t1",
      from: "Grace <grace@example.com>",
      to: "ada@example.com",
      subject: "Lunch on Friday",
      body: "Shall we have lunch on Friday?",
      labels: ["INBOX", "UNREAD"],
    },
    {
      id: "m2",
      threadId: "t2",
      from: "News <news@weekly.example>",
      to: "ada@example.com",
      subject: "This week",
      body: "Everything that happened this week.",
      labels: ["INBOX"],
    },
  ],
});

const make = (mailbox: Mailbox) =>
  Testing.make(app, { http: gmailStandIn(mailbox), tokens: { "gmail:u1": mailbox.token } });

it.effect("searches, reads, labels and sends with the caller's own Gmail", () =>
  Effect.gen(function* () {
    const mailbox = inbox();
    const gmail = yield* make(mailbox);

    const found = yield* gmail.callTool("search_mail", { query: "from:grace" }, { as: "u1" });
    expect(found.structured).toMatchObject([{ id: "m1", subject: "Lunch on Friday" }]);

    const read = yield* gmail.callTool("read_mail", { id: "m1" }, { as: "u1" });
    expect(read.structured).toMatchObject({ body: "Shall we have lunch on Friday?" });

    const archived = yield* gmail.callTool(
      "label_mail",
      { id: "m2", add: ["STARRED"], remove: ["INBOX"] },
      { as: "u1" },
    );
    expect(archived.structured).toMatchObject({ id: "m2", labels: ["STARRED"] });

    const sent = yield* gmail.callTool(
      "send_mail",
      { to: "grace@example.com", subject: "Re: Lunch on Friday", body: "Yes, one o'clock." },
      { as: "u1" },
    );
    expect(sent.isError).toBe(false);
    expect(mailbox.messages.at(-1)).toMatchObject({
      to: "grace@example.com",
      subject: "Re: Lunch on Friday",
      body: "Yes, one o'clock.",
      labels: ["SENT"],
    });
  }).pipe(Effect.scoped),
);

it.effect("tells a member who has not linked Gmail where to link it", () =>
  Effect.gen(function* () {
    const gmail = yield* make(inbox());
    const refused = yield* gmail.callTool("search_mail", { query: "" }, { as: "u2" });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("gmail");
  }).pipe(Effect.scoped),
);
