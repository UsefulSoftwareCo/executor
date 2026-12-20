import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { app } from "../index.ts";
import { declaredScopes, gmailStandIn, type Mailbox } from "./gmail-stand-in.ts";

const readonly = "https://www.googleapis.com/auth/gmail.readonly";

const mailbox = (grant: Partial<Pick<Mailbox, "scopes" | "expiresAt">> = {}): Mailbox => ({
  token: "token-u1",
  address: "ada@example.com",
  messages: [
    {
      id: "m1",
      threadId: "m1",
      from: "Grace <grace@example.com>",
      to: "ada@example.com",
      subject: "Hello",
      body: "Hi",
      labels: ["INBOX", "UNREAD"],
    },
  ],
  ...grant,
});

const open = (box: Mailbox, settings: Record<string, string> = {}) =>
  Testing.make(app, { http: gmailStandIn(box), tokens: { "gmail:u1": box.token }, settings });

it.effect("the app asks Google for a scope that covers every Gmail call its tools make", () =>
  Effect.gen(function* () {
    expect(declaredScopes, "the app's Gmail account declares its scopes").not.toEqual([]);
    const box = mailbox({ scopes: declaredScopes });
    const gmail = yield* open(box);
    for (const [tool, input] of [
      ["search_mail", { query: "in:inbox" }],
      ["read_mail", { id: "m1" }],
      ["list_labels", {}],
      ["label_mail", { id: "m1", remove: ["UNREAD"] }],
    ] as const) {
      const answer = yield* gmail.callTool(tool, input, { as: "u1" });
      expect(answer.isError, `${tool} with only the declared scopes: ${answer.text}`).toBe(false);
    }
  }).pipe(Effect.scoped),
);

it.effect("a token without the scope a call needs is refused, and so is an expired one", () =>
  Effect.gen(function* () {
    const narrow = yield* open(mailbox({ scopes: [readonly] }));
    expect(
      (yield* narrow.callTool("search_mail", { query: "in:inbox" }, { as: "u1" })).isError,
    ).toBe(false);
    const labelled = yield* narrow.callTool(
      "label_mail",
      { id: "m1", remove: ["UNREAD"] },
      { as: "u1" },
    );
    expect(labelled.isError, "changing labels needs more than read access").toBe(true);
    expect(labelled.text ?? "").toContain(
      "Gmail answered 403: Request had insufficient authentication scopes. (insufficientPermissions)",
    );

    const expired = yield* open(mailbox({ expiresAt: 0 }));
    const searched = yield* expired.callTool("search_mail", { query: "in:inbox" }, { as: "u1" });
    expect(searched.isError, "an expired token is refused").toBe(true);
  }).pipe(Effect.scoped),
);

it.effect("a held send with a read-only token fails when its hold ends, and nothing is sent", () =>
  Effect.gen(function* () {
    const box = mailbox({ scopes: [readonly] });
    const gmail = yield* open(box, { SEND_HOLD: "10 seconds" });
    yield* gmail.callTool(
      "send_mail",
      { to: "grace@example.com", subject: "Hi", body: "Hello" },
      { as: "u1" },
    );
    yield* gmail.advance("11 seconds");
    expect(box.messages.filter((message) => message.labels.includes("SENT"))).toEqual([]);
    const held = (yield* gmail.callTool("held_sends", {}, { as: "u1" })).structured as Array<{
      state: string;
      error: string | null;
    }>;
    expect(held).toEqual([expect.objectContaining({ state: "failed" })]);
    expect(held[0]!.error ?? "").toContain(
      "Gmail answered 403: Request had insufficient authentication scopes. (insufficientPermissions)",
    );
  }).pipe(Effect.scoped),
);
