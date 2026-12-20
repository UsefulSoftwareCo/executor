import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { app } from "../index.ts";
import { gmailStandIn, type Mailbox } from "./gmail-stand-in.ts";
import { googleSigner } from "./google-signing.ts";

const work = (): Mailbox => ({ token: "token-work", address: "ada@work.example", messages: [] });
const home = (): Mailbox => ({ token: "token-home", address: "ada@home.example", messages: [] });

const both = (boxes: ReadonlyArray<Mailbox>) =>
  HttpClient.make((request) => {
    const box = boxes.find(
      (candidate) => request.headers["authorization"] === `Bearer ${candidate.token}`,
    );
    if (box !== undefined && new URL(request.url).pathname.endsWith("/users/me/profile"))
      return Effect.succeed(
        HttpClientResponse.fromWeb(request, Response.json({ emailAddress: box.address })),
      );
    return gmailStandIn(box ?? boxes[0]!).execute(request);
  });

const migrations = new URL("../migrations", import.meta.url);
const appUrl = "https://mailboxes.example.com";
const topic = "projects/ladder/topics/gmail";
const subscription = "projects/ladder/subscriptions/gmail-push";
const serviceAccount = "gmail-push@ladder.iam.gserviceaccount.com";

const push = (email: string, messageId: string) =>
  JSON.stringify({
    message: {
      data: Buffer.from(JSON.stringify({ emailAddress: email, historyId: "2" })).toString("base64"),
      messageId,
      publishTime: new Date(0).toISOString(),
    },
    subscription,
  });

it.effect(
  "two Gmail accounts of one member: both listed, each read by its id, each push reaching its own, and unlinking one leaving the other",
  () =>
    Effect.gen(function* () {
      const boxes = [work(), home()];
      const google = yield* googleSigner;
      const test = yield* Testing.make(app, {
        http: google.withKeys(both(boxes)),
        tokens: {
          "mail:u1#acct-work": { token: "token-work", label: "Work" },
          "mail:u1#acct-home": { token: "token-home", label: "Home" },
        },
        migrations,
        appUrl,
        settings: {
          PUBSUB_TOPIC: topic,
          PUBSUB_SUBSCRIPTION: subscription,
          PUBSUB_PUSH_SERVICE_ACCOUNT: serviceAccount,
        },
      });
      yield* test.link("mail:u1#acct-work", { externalId: "ada@work.example" });
      yield* test.link("mail:u1#acct-home", { externalId: "ada@home.example" });
      expect(boxes.map((box) => box.watch)).toEqual([{ topicName: topic }, { topicName: topic }]);

      const listed = yield* test.callTool("mailboxes", {}, { as: "u1" });
      expect(listed.structured).toEqual([
        { id: "acct-work", label: "Work", email: "ada@work.example" },
        { id: "acct-home", label: "Home", email: "ada@home.example" },
      ]);
      for (const [id, email] of [
        ["acct-work", "ada@work.example"],
        ["acct-home", "ada@home.example"],
      ] as const) {
        const read = yield* test.callTool("labels", { accountId: id }, { as: "u1" });
        expect(read.structured).toMatchObject({ email });
        expect((read.structured as { labels: Array<string> }).labels).toContain("INBOX");
      }
      const stranger = yield* test.callTool("labels", { accountId: "acct-x" }, { as: "u1" });
      expect(stranger.isError).toBe(true);
      expect(stranger.text).toBe("No mail account acct-x is linked for user:u1.");

      const now = Math.floor(Date.now() / 1000);
      const signed = yield* google.sign({
        iss: "https://accounts.google.com",
        aud: `${appUrl}/webhooks/gmail`,
        exp: now + 600,
        email: serviceAccount,
        email_verified: true,
      });
      const send = (email: string, messageId: string) =>
        test.fetch("/webhooks/gmail", {
          init: {
            method: "POST",
            headers: { "content-type": "application/json", authorization: signed },
            body: push(email, messageId),
          },
        });
      expect((yield* send("ada@work.example", "p-work")).status).toBe(204);
      expect((yield* send("ada@home.example", "p-home")).status).toBe(204);
      expect((yield* test.callTool("pushes", {}, { as: "u1" })).structured).toEqual([
        { messageId: "p-home", accountId: "acct-home", email: "ada@home.example" },
        { messageId: "p-work", accountId: "acct-work", email: "ada@work.example" },
      ]);

      yield* test.unlink("mail:u1#acct-work");
      expect(boxes[0]!.watch, "unlinking stops that mailbox's watch").toBeUndefined();
      expect(boxes[1]!.watch).toEqual({ topicName: topic });
      expect((yield* test.callTool("mailboxes", {}, { as: "u1" })).structured).toEqual([
        { id: "acct-home", label: "Home", email: "ada@home.example" },
      ]);
    }).pipe(Effect.scoped),
);
