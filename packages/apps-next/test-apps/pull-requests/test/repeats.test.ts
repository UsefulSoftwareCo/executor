import { expect, it } from "@effect/vitest";
import { Accounts, Webhooks } from "apps";
import * as Testing from "apps/testing";
import { Deferred, Effect, Fiber, Redacted, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { createHmac } from "node:crypto";
import { GitHub } from "../providers.ts";

const accounts = Accounts.declare({ user: { github: GitHub } });
const subscriptions: Array<{ readonly url: string; readonly secret: string }> = [];
const handled: Array<string> = [];
const gates: Array<Deferred.Deferred<void, string>> = [];
let running = 0;
let mostAtOnce = 0;

const repeats = Webhooks.make({
  account: accounts.user.github,
  path: "/webhooks/repeats",
  state: Schema.Struct({}),
  signature: Webhooks.hmacSha256({
    header: "x-hub-signature-256",
    prefix: "sha256=",
  }),
  id: ({ headers }) => headers["x-github-delivery"] ?? "",
  register: ({ callbackUrl, secret }) =>
    Effect.sync(() => {
      subscriptions.push({ url: callbackUrl, secret: Redacted.value(secret) });
      return {};
    }),
  unregister: () => Effect.void,
  handle: ({ delivery }) =>
    Effect.suspend(() => {
      const text = new TextDecoder().decode(delivery.body);
      handled.push(text);
      if (text !== "held") return text === "fails" ? Effect.fail("handle failed") : Effect.void;
      running += 1;
      mostAtOnce = Math.max(mostAtOnce, running);
      return Effect.flatMap(Deferred.make<void, string>(), (gate) => {
        gates.push(gate);
        return Deferred.await(gate);
      }).pipe(Effect.ensuring(Effect.sync(() => (running -= 1))));
    }),
});

const github = HttpClient.make((request) =>
  Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({ id: 1, login: "asha" }))),
);

const setUp = Effect.gen(function* () {
  subscriptions.length = 0;
  handled.length = 0;
  gates.length = 0;
  running = 0;
  mostAtOnce = 0;
  const viewer = yield* Testing.make(repeats, {
    http: github,
    tokens: { "github:u1": "gh-u1" },
    appUrl: "https://repeats.example.com",
  });
  yield* viewer.link("github:u1");
  const subscription = subscriptions[0]!;
  const deliver = (body: string, delivery: string) =>
    Effect.map(
      viewer.fetch(new URL(subscription.url).pathname, {
        init: {
          method: "POST",
          headers: {
            "content-length": String(new TextEncoder().encode(body).byteLength),
            "x-hub-signature-256": `sha256=${createHmac("sha256", subscription.secret).update(body).digest("hex")}`,
            "x-github-delivery": delivery,
          },
          body,
        },
      }),
      (response) => response.status,
    );
  return { deliver, viewer };
});

it.effect(
  "a delivery sent again with the same id is answered 204 without reaching handle, and another id reaches it",
  () =>
    Effect.gen(function* () {
      const { deliver } = yield* setUp;
      expect(yield* deliver("first", "delivery-1")).toBe(204);
      expect(yield* deliver("first", "delivery-1"), "the repeat is acknowledged").toBe(204);
      expect(yield* deliver("second", "delivery-2")).toBe(204);
      expect(handled, "handle ran once for each delivery id").toEqual(["first", "second"]);
    }).pipe(Effect.scoped),
);

it.effect("a delivery whose handle failed reaches handle again when it is sent again", () =>
  Effect.gen(function* () {
    const { deliver } = yield* setUp;
    expect(yield* deliver("fails", "delivery-3")).toBe(500);
    expect(yield* deliver("fails", "delivery-3"), "the retry is handled, not acknowledged").toBe(
      500,
    );
    expect(handled).toEqual(["fails", "fails"]);
  }).pipe(Effect.scoped),
);

const entered = (count: number) =>
  Effect.gen(function* () {
    while (handled.filter((text) => text === "held").length < count) yield* Effect.yieldNow;
  });

it.effect(
  "a handler still running at its deadline is stopped and answered 500, a retry after it runs alone, and the stopped handler's later end leaves the retry's record",
  () =>
    Effect.gen(function* () {
      const { deliver, viewer } = yield* setUp;
      const first = yield* Effect.forkChild(deliver("held", "delivery-held"));
      yield* entered(1);
      expect(yield* deliver("held", "delivery-held"), "a repeat while it runs").toBe(409);
      yield* viewer.advance("601 seconds");
      const second = yield* Effect.forkChild(deliver("held", "delivery-held"));
      yield* entered(2);
      yield* Deferred.fail(gates[0]!, "the first handler ends late");
      yield* Deferred.succeed(gates[1]!, undefined);
      expect(yield* Fiber.join(second), "the retry after the deadline").toBe(204);
      expect(yield* Fiber.join(first), "the first handler was stopped at its deadline").toBe(500);
      expect(mostAtOnce, "the two handlers never ran at once").toBe(1);
      expect(
        yield* deliver("held", "delivery-held"),
        "the retry's record still answers a repeat",
      ).toBe(204);
      expect(handled.filter((text) => text === "held").length).toBe(2);
    }).pipe(Effect.scoped),
);

it.effect(
  "the last 1000 delivery ids are kept, and one older than that reaches handle again",
  () =>
    Effect.gen(function* () {
      const { deliver } = yield* setUp;
      for (let index = 0; index <= 1000; index++)
        expect(yield* deliver(`kept ${index}`, `delivery-${index}`)).toBe(204);
      expect(yield* deliver("kept 1000", "delivery-1000"), "a recent id is still kept").toBe(204);
      expect(yield* deliver("kept 0", "delivery-0"), "the oldest id was let go").toBe(204);
      expect(handled.filter((text) => text === "kept 0").length).toBe(2);
      expect(handled.filter((text) => text === "kept 1000").length).toBe(1);
    }).pipe(Effect.scoped),
  60_000,
);
