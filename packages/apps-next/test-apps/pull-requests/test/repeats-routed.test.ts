import { expect, it } from "@effect/vitest";
import { Accounts, Webhooks } from "apps";
import * as Testing from "apps/testing";
import { Effect, Redacted, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { createHmac } from "node:crypto";
import { GitHub } from "../providers.ts";

const accounts = Accounts.declare({ user: { github: GitHub } });
const handled: Array<string> = [];
const secret = "routed-app-secret";

const routed = Webhooks.make({
  account: accounts.user.github,
  path: "/webhooks/routed",
  state: Schema.Struct({}),
  signature: Webhooks.hmacSha256({ header: "x-hub-signature-256", prefix: "sha256=" }),
  secret: Effect.succeed(Redacted.make(secret)),
  id: ({ headers }) => headers["x-github-delivery"] ?? "",
  route: () => Effect.succeed(["external-1", "external-2"]),
  register: () => Effect.succeed({}),
  unregister: () => Effect.void,
  handle: ({ account, delivery }) =>
    Effect.suspend(() => {
      const text = new TextDecoder().decode(delivery.body);
      handled.push(`${account.userId}:${text}`);
      return text === "fails" && account.userId === "u2"
        ? Effect.fail("handle failed")
        : Effect.void;
    }),
});

const github = HttpClient.make((request) =>
  Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({ id: 1, login: "asha" }))),
);

const setUp = Effect.gen(function* () {
  handled.length = 0;
  const viewer = yield* Testing.make(routed, {
    http: github,
    tokens: { "github:u1": "gh-u1", "github:u2": "gh-u2" },
    appUrl: "https://routed.example.com",
  });
  yield* viewer.link("github:u1", { externalId: "external-1" });
  yield* viewer.link("github:u2", { externalId: "external-2" });
  const deliver = (body: string, delivery: string) =>
    Effect.map(
      viewer.fetch("/webhooks/routed", {
        init: {
          method: "POST",
          headers: {
            "content-length": String(new TextEncoder().encode(body).byteLength),
            "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
            "x-github-delivery": delivery,
          },
          body,
        },
      }),
      (response) => response.status,
    );
  return { deliver };
});

it.effect(
  "a routed delivery sent again with the same id reaches no account's handle again, and another id reaches each",
  () =>
    Effect.gen(function* () {
      const { deliver } = yield* setUp;
      expect(yield* deliver("first", "routed-1")).toBe(204);
      expect(yield* deliver("first", "routed-1"), "the repeat is acknowledged").toBe(204);
      expect(yield* deliver("second", "routed-2")).toBe(204);
      expect(handled).toEqual(["u1:first", "u2:first", "u1:second", "u2:second"]);
    }).pipe(Effect.scoped),
);

it.effect(
  "a routed delivery one account's handle failed for reaches every account again when it is sent again",
  () =>
    Effect.gen(function* () {
      const { deliver } = yield* setUp;
      expect(yield* deliver("fails", "routed-3")).toBe(500);
      expect(yield* deliver("fails", "routed-3")).toBe(500);
      expect(handled).toEqual(["u1:fails", "u2:fails", "u1:fails", "u2:fails"]);
    }).pipe(Effect.scoped),
);
