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
      const send = (authorization: string | undefined, messageId: string) => {
        const body = push("ada@example.com", messageId);
        return gmail.fetch("/webhooks/gmail", {
          init: {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "content-length": String(Buffer.byteLength(body)),
              ...(authorization === undefined ? {} : { authorization }),
            },
            body,
          },
        });
      };
      expect((yield* send(undefined, "p0")).status).toBe(401);
      expect(
        (yield* send(yield* google.sign(claims("https://elsewhere.example/webhooks/gmail")), "p1"))
          .status,
      ).toBe(401);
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
      const send = (authorization: string, messageId: string, through = subscription) => {
        const body = JSON.stringify({
          message: {
            data: Buffer.from(
              JSON.stringify({ emailAddress: "ada@example.com", historyId: "2" }),
            ).toString("base64"),
            messageId,
            publishTime: new Date(0).toISOString(),
          },
          subscription: through,
        });
        return gmail.fetch("/webhooks/gmail", {
          init: {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "content-length": String(Buffer.byteLength(body)),
              authorization,
            },
            body,
          },
        });
      };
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
        expect((yield* send(authorization, `p-${why}`, through)).status, why).toBe(401);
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
  "the hourly renewal watches a mailbox again when its watch is within two days of lapsing",
  () =>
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
      box.watch = undefined;
      yield* gmail.advance("1 hour");
      expect(box.watch, "a watch with days left is not renewed").toBeUndefined();
      const rows = yield* gmail.sql<{ id: string; value: Uint8Array | string }>`
      SELECT id, value FROM apps_key_value WHERE id LIKE 'apps.webhooks:/webhooks/gmail@%'`;
      expect(rows, "the member's subscription is kept by the helper").toHaveLength(1);
      const text =
        typeof rows[0]!.value === "string"
          ? rows[0]!.value
          : new TextDecoder().decode(rows[0]!.value);
      const kept = JSON.parse(text) as { state: { expiresAt: number | null } };
      const lapsing = JSON.stringify({ ...kept, state: { expiresAt: 0 } });
      yield* gmail.sql`UPDATE apps_key_value SET value = ${new TextEncoder().encode(lapsing)} WHERE id = ${rows[0]!.id}`;
      yield* gmail.advance("1 hour");
      expect(box.watch, "a lapsing watch is registered again").toEqual({
        topicName: "projects/ladder/topics/gmail",
      });
      const [after] = yield* gmail.sql<{ value: Uint8Array | string }>`
      SELECT value FROM apps_key_value WHERE id = ${rows[0]!.id}`;
      const renewed = JSON.parse(
        typeof after!.value === "string" ? after!.value : new TextDecoder().decode(after!.value),
      ) as { state: { expiresAt: number | null } };
      expect(renewed.state.expiresAt, "the renewed expiry is kept").toBeGreaterThan(0);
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
