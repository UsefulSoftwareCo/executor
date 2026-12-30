import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { app } from "../index.ts";
import { gmailStandIn, type Mailbox, type StoredMessage } from "./gmail-stand-in.ts";
import { googleSigner } from "./google-signing.ts";

const letter = (id: string, newsletter: boolean): StoredMessage => ({
  id,
  threadId: id,
  from: newsletter ? "The Weekly <news@weekly.example>" : "Grace <grace@example.com>",
  to: "ada@example.com",
  subject: newsletter ? `Issue ${id}` : `Note ${id}`,
  body: "Hello",
  ...(newsletter
    ? { headers: { "List-Unsubscribe": "<https://weekly.example/unsubscribe>" } }
    : {}),
  labels: ["INBOX", "UNREAD"],
});

const mailbox = (): Mailbox => ({
  token: "token-u1",
  address: "ada@example.com",
  messages: [letter("m1", false), letter("n1", true)],
});

const inbox = (box: Mailbox) =>
  box.messages.filter((message) => message.labels.includes("INBOX")).map((message) => message.id);

const migrations = new URL("../migrations", import.meta.url);

it.effect("with no topic, a job every minute archives newsletters and leaves other mail", () =>
  Effect.gen(function* () {
    const box = mailbox();
    const gmail = yield* Testing.make(app, {
      http: gmailStandIn(box),
      tokens: { "gmail:u1": box.token },
      migrations,
      settings: {},
    });
    yield* gmail.advance("61 seconds");
    expect(inbox(box)).toEqual(["m1"]);
    box.messages.push(letter("n2", true));
    yield* gmail.advance("60 seconds");
    expect(inbox(box)).toEqual(["m1"]);
  }).pipe(Effect.scoped),
);

const push = (email: string, messageId: string) =>
  JSON.stringify({
    message: {
      data: Buffer.from(JSON.stringify({ emailAddress: email, historyId: "2" })).toString("base64"),
      messageId,
      publishTime: new Date(0).toISOString(),
    },
    subscription: "projects/ladder/subscriptions/gmail-push",
  });

const appUrl = "https://gmail.example.com";
const pushSettings = {
  PUBSUB_TOPIC: "projects/ladder/topics/gmail",
  PUBSUB_SUBSCRIPTION: "projects/ladder/subscriptions/gmail-push",
  PUBSUB_PUSH_SERVICE_ACCOUNT: "gmail-push@ladder.iam.gserviceaccount.com",
};

it.effect(
  "with a topic, a push Google signed archives the newsletter, a forged one is refused, and nothing polls",
  () =>
    Effect.gen(function* () {
      const box = mailbox();
      const google = yield* googleSigner;
      const gmail = yield* Testing.make(app, {
        http: google.withKeys(gmailStandIn(box)),
        tokens: { "gmail:u1": box.token },
        migrations,
        appUrl,
        settings: pushSettings,
      });
      yield* gmail.link("gmail:u1", { externalId: "ada@example.com" });
      yield* gmail.advance("2 minutes");
      expect(inbox(box)).toEqual(["m1", "n1"]);
      box.messages.push(letter("n2", true));

      const now = Math.floor(Date.now() / 1000);
      const claims = (audience: string) => ({
        iss: "https://accounts.google.com",
        aud: audience,
        exp: now + 600,
        email: pushSettings.PUBSUB_PUSH_SERVICE_ACCOUNT,
        email_verified: true,
      });
      const send = (authorization: string | undefined, messageId: string) =>
        gmail.fetch("/webhooks/gmail", {
          init: {
            method: "POST",
            headers: {
              "content-type": "application/json",
              ...(authorization === undefined ? {} : { authorization }),
            },
            body: push("ada@example.com", messageId),
          },
        });
      expect((yield* send(undefined, "p0")).status).toBe(403);
      expect(
        (yield* send(yield* google.sign(claims("https://elsewhere.example/webhooks/gmail")), "p1"))
          .status,
      ).toBe(403);
      expect(inbox(box)).toEqual(["m1", "n1", "n2"]);

      expect(
        (yield* send(yield* google.sign(claims(`${appUrl}/webhooks/gmail`)), "p2")).status,
      ).toBe(204);
      yield* gmail.settle;
      expect(inbox(box)).toEqual(["m1", "n1"]);
    }).pipe(Effect.scoped),
);

const subscription = pushSettings.PUBSUB_SUBSCRIPTION;
const serviceAccount = pushSettings.PUBSUB_PUSH_SERVICE_ACCOUNT;

it.effect(
  "a push Google signed for the app's address is refused when another service account sent it, or it came through another subscription",
  () =>
    Effect.gen(function* () {
      const box = mailbox();
      const google = yield* googleSigner;
      const gmail = yield* Testing.make(app, {
        http: google.withKeys(gmailStandIn(box)),
        tokens: { "gmail:u1": box.token },
        migrations,
        appUrl,
        settings: pushSettings,
      });
      yield* gmail.link("gmail:u1", { externalId: "ada@example.com" });
      box.messages.push(letter("n2", true));
      const now = Math.floor(Date.now() / 1000);
      const signed = (claims: Record<string, unknown>) =>
        google.sign({
          iss: "https://accounts.google.com",
          aud: `${appUrl}/webhooks/gmail`,
          exp: now + 600,
          email: serviceAccount,
          email_verified: true,
          ...claims,
        });
      const send = (authorization: string, messageId: string, through = subscription) =>
        gmail.fetch("/webhooks/gmail", {
          init: {
            method: "POST",
            headers: { "content-type": "application/json", authorization },
            body: JSON.stringify({
              message: {
                data: Buffer.from(
                  JSON.stringify({ emailAddress: "ada@example.com", historyId: "2" }),
                ).toString("base64"),
                messageId,
                publishTime: new Date(0).toISOString(),
              },
              subscription: through,
            }),
          },
        });
      const intruder = "pusher@another-project.iam.gserviceaccount.com";
      for (const [why, authorization, through] of [
        ["another project's service account", yield* signed({ email: intruder }), subscription],
        ["no sender at all", yield* signed({ email: undefined }), subscription],
        [
          "a sender Google has not verified",
          yield* signed({ email_verified: false }),
          subscription,
        ],
        [
          "another subscription on the same address",
          yield* signed({}),
          "projects/another-project/subscriptions/gmail-push",
        ],
      ] as const) {
        expect((yield* send(authorization, `p-${why}`, through)).status, why).toBe(403);
      }
      yield* gmail.settle;
      expect(inbox(box), "nothing was archived for a push the app did not ask for").toEqual([
        "m1",
        "n1",
        "n2",
      ]);
      expect((yield* send(yield* signed({}), "p-ours")).status).toBe(204);
      yield* gmail.settle;
      expect(inbox(box)).toEqual(["m1", "n1"]);
    }).pipe(Effect.scoped),
);

it.effect(
  "once a topic is set, the hourly job registers Gmail's watch for a member linked before it",
  () =>
    Effect.gen(function* () {
      const box = mailbox();
      const gmail = yield* Testing.make(app, {
        http: gmailStandIn(box),
        tokens: { "gmail:u1": box.token },
        migrations,
        settings: { PUBSUB_TOPIC: "projects/ladder/topics/gmail" },
      });
      yield* gmail.sql`INSERT INTO mailboxes (user_id, email, watch_expires_at) VALUES ('u1', 'ada@example.com', NULL)`;
      expect(box.watch).toBeUndefined();
      yield* gmail.advance("1 hour");
      expect(box.watch).toEqual({ topicName: "projects/ladder/topics/gmail" });
      const [row] = yield* gmail.sql<{
        watch_expires_at: number | null;
      }>`SELECT watch_expires_at FROM mailboxes WHERE user_id = 'u1'`;
      expect(row?.watch_expires_at).not.toBeNull();
    }).pipe(Effect.scoped),
);

it.effect("linking registers Gmail's watch with the topic and unlinking stops it", () =>
  Effect.gen(function* () {
    const box = mailbox();
    const gmail = yield* Testing.make(app, {
      http: gmailStandIn(box),
      tokens: { "gmail:u1": box.token },
      migrations,
      settings: { PUBSUB_TOPIC: "projects/ladder/topics/gmail" },
    });
    yield* gmail.link("gmail:u1", { externalId: "ada@example.com" });
    expect(box.watch).toEqual({ topicName: "projects/ladder/topics/gmail" });
    expect(yield* gmail.sql`SELECT user_id, email FROM mailboxes`).toEqual([
      { user_id: "u1", email: "ada@example.com" },
    ]);
    yield* gmail.link("gmail:u1", { cause: "deploy", externalId: "ada@example.com" });
    expect(inbox(box)).toEqual(["m1", "n1"]);
    yield* gmail.unlink("gmail:u1");
    expect(box.watch).toBeUndefined();
    expect(yield* gmail.sql`SELECT user_id FROM mailboxes`).toEqual([]);
  }).pipe(Effect.scoped),
);
