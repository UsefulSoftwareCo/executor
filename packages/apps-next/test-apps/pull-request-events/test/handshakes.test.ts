import { expect, it } from "@effect/vitest";
import { Webhooks } from "apps";
import { Effect, Option, Redacted } from "effect";
import { createHmac } from "node:crypto";

const secret = Redacted.make("app-secret");
const bytes = (text: string) => new TextEncoder().encode(text);

it.effect(
  "X's CRC: a crc_token is answered with the base64 HMAC X expects, and nothing else is",
  () =>
    Effect.gen(function* () {
      const answer = yield* Webhooks.xCrc.answer({
        url: new URL("https://app.example/webhooks/x/abc?crc_token=challenge-1"),
        headers: {},
        body: new Uint8Array(),
        secret,
      });
      expect(Option.isSome(answer)).toBe(true);
      const sent = JSON.parse(
        new TextDecoder().decode(
          (Option.getOrThrow(answer) as unknown as { body: { body: Uint8Array } }).body.body,
        ),
      ) as { response_token: string };
      expect(sent.response_token).toBe(
        `sha256=${createHmac("sha256", "app-secret").update("challenge-1").digest("base64")}`,
      );
      const none = yield* Webhooks.xCrc.answer({
        url: new URL("https://app.example/webhooks/x/abc"),
        headers: {},
        body: new Uint8Array(),
        secret,
      });
      expect(Option.isNone(none)).toBe(true);
    }),
);

it.effect("Slack's challenge is answered only for a url_verification body", () =>
  Effect.gen(function* () {
    const input = (body: string) => ({
      url: new URL("https://app.example/webhooks/slack/abc"),
      headers: {},
      body: bytes(body),
      secret,
    });
    const answer = yield* Webhooks.slackChallenge.answer(
      input(JSON.stringify({ type: "url_verification", challenge: "c-1" })),
    );
    expect(Option.isSome(answer)).toBe(true);
    for (const other of [JSON.stringify({ type: "event_callback" }), "not JSON"]) {
      expect(Option.isNone(yield* Webhooks.slackChallenge.answer(input(other))), other).toBe(true);
    }
  }),
);

it.effect("Slack's signature covers v0:timestamp:body and refuses a stale timestamp", () =>
  Effect.gen(function* () {
    const body = bytes('{"type":"event_callback"}');
    const signed = (timestamp: number, key = "app-secret") =>
      `v0=${createHmac("sha256", key)
        .update(`v0:${timestamp}:${new TextDecoder().decode(body)}`)
        .digest("hex")}`;
    const now = Math.floor(Date.now() / 1000);
    const verify = (timestamp: number, signature: string) =>
      Webhooks.slackSignature.verify({
        headers: {
          "x-slack-request-timestamp": String(timestamp),
          "x-slack-signature": signature,
        },
        body,
        secret,
      });
    expect(yield* verify(now, signed(now))).toBe(true);
    expect(yield* verify(now, signed(now, "another secret"))).toBe(false);
    expect(yield* verify(now - 600, signed(now - 600)), "older than five minutes").toBe(false);
    expect(yield* verify(now, signed(now - 1)), "the timestamp is part of what is signed").toBe(
      false,
    );
  }),
);

it.effect("X's delivery signature is a base64 HMAC of the raw body", () =>
  Effect.gen(function* () {
    const body = bytes('{"for_user_id":"1"}');
    const x = Webhooks.hmacSha256({
      header: "x-twitter-webhooks-signature",
      prefix: "sha256=",
      encoding: "base64",
    });
    const sign = (key: string) =>
      `sha256=${createHmac("sha256", key).update(body).digest("base64")}`;
    expect(
      yield* x.verify({
        headers: { "x-twitter-webhooks-signature": sign("app-secret") },
        body,
        secret,
      }),
    ).toBe(true);
    expect(
      yield* x.verify({ headers: { "x-twitter-webhooks-signature": sign("guess") }, body, secret }),
    ).toBe(false);
  }),
);
