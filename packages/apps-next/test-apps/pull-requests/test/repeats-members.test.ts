import { expect, it } from "@effect/vitest";
import { Accounts, Provider, Webhooks } from "apps";
import * as Testing from "apps/testing";
import { Deferred, Effect, Fiber, Redacted, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { createHmac } from "node:crypto";
import { SqlClient } from "effect/sql";
import * as Ledger from "../../../src/internal/delivery-ledger.ts";
import { GitHub } from "../providers.ts";

const accounts = Accounts.declare({ user: { github: Provider.many(GitHub) } });
const hooks = new Map<string, { readonly url: string; readonly secret: string }>();
const handled: Array<{
  readonly member: string;
  readonly account: string;
  readonly token: string;
}> = [];
let gate: Deferred.Deferred<void> | undefined;

const repository = Webhooks.make({
  account: accounts.user.github,
  path: "/webhooks/repository",
  state: Schema.Struct({ hookOf: Schema.String }),
  signature: Webhooks.hmacSha256({ header: "x-hub-signature-256", prefix: "sha256=" }),
  id: ({ headers }) => headers["x-github-delivery"] ?? "",
  register: ({ account, callbackUrl, secret }) =>
    Effect.sync(() => {
      hooks.set(account.id, { url: callbackUrl, secret: Redacted.value(secret) });
      return { hookOf: account.id };
    }),
  unregister: () => Effect.void,
  handle: ({ account, state }) =>
    Effect.gen(function* () {
      expect(state.hookOf, "the state is the handled account's own").toBe(account.id);
      const answer = yield* account.http.get("https://api.github.com/user");
      const { login } = (yield* answer.json) as { readonly login: string };
      handled.push({ member: account.userId ?? "", account: account.id, token: login });
      if (gate !== undefined) yield* Deferred.await(gate);
    }),
});

const github = HttpClient.make((request) =>
  Effect.succeed(
    HttpClientResponse.fromWeb(
      request,
      Response.json({ id: 1, login: (request.headers["authorization"] ?? "").split(" ").at(-1) }),
    ),
  ),
);

const setUp = Effect.gen(function* () {
  hooks.clear();
  handled.length = 0;
  gate = undefined;
  const viewer = yield* Testing.make(repository, {
    http: github,
    tokens: {
      "github:u1#acc-1": "token-1",
      "github:u1#acc-1b": "token-1b",
      "github:u2#acc-2": "token-2",
    },
    appUrl: "https://repository.example.com",
  });
  yield* viewer.link("github:u1#acc-1");
  yield* viewer.link("github:u1#acc-1b");
  yield* viewer.link("github:u2#acc-2");
  const deliver = (account: string, delivery: string) => {
    const hook = hooks.get(account)!;
    return Effect.map(
      viewer.fetch(new URL(hook.url).pathname, {
        init: {
          method: "POST",
          headers: {
            "content-length": "2",
            "x-hub-signature-256": `sha256=${createHmac("sha256", hook.secret).update("{}").digest("hex")}`,
            "x-github-delivery": delivery,
          },
          body: "{}",
        },
      }),
      (response) => response.status,
    );
  };
  return { deliver, viewer };
});

const first = { member: "u1", account: "acc-1", token: "token-1" };
const second = { member: "u2", account: "acc-2", token: "token-2" };

it.effect(
  "an event GitHub sends to two members' hooks with one delivery id is handled once for each, with their own account",
  () =>
    Effect.gen(function* () {
      const { deliver } = yield* setUp;
      expect(yield* deliver("acc-1", "event-1")).toBe(204);
      expect(yield* deliver("acc-2", "event-1")).toBe(204);
      expect(handled).toEqual([first, second]);
      expect(yield* deliver("acc-1", "event-1"), "sent again").toBe(204);
      expect(yield* deliver("acc-2", "event-1"), "sent again").toBe(204);
      expect(handled, "neither member's handler ran again").toEqual([first, second]);
    }).pipe(Effect.scoped),
);

it.effect("one member's running handler does not turn the other member's delivery away", () =>
  Effect.gen(function* () {
    const { deliver } = yield* setUp;
    const held = yield* Deferred.make<void>();
    gate = held;
    const one = yield* Effect.forkChild(deliver("acc-1", "event-2"));
    while (handled.length < 1) yield* Effect.yieldNow;
    const two = yield* Effect.forkChild(deliver("acc-2", "event-2"));
    while (handled.length < 2 && two.pollUnsafe() === undefined) yield* Effect.yieldNow;
    yield* Deferred.succeed(held, undefined);
    expect(yield* Fiber.join(one)).toBe(204);
    expect(yield* Fiber.join(two)).toBe(204);
    expect(handled).toEqual([first, second]);
  }).pipe(Effect.scoped),
);

it.effect("a member whose two accounts both cover the repository gets the event once", () =>
  Effect.gen(function* () {
    const { deliver } = yield* setUp;
    expect(yield* deliver("acc-1", "event-3")).toBe(204);
    expect(yield* deliver("acc-1b", "event-3")).toBe(204);
    expect(handled).toEqual([first]);
  }).pipe(Effect.scoped),
);

it.effect(
  "an event handled before ids were kept for each member is not handled again when it is sent again",
  () =>
    Effect.gen(function* () {
      const { deliver, viewer } = yield* setUp;
      yield* deliver("acc-1", "creates the table");
      handled.length = 0;
      const earlier = (id: string, done: number) =>
        viewer.sql`INSERT INTO apps_webhook_claims (path, id, claim, claimed_at, handled)
          SELECT '/webhooks/repository', ${id}, 'earlier', max(claimed_at), ${done}
          FROM apps_webhook_claims`;
      yield* earlier("event-4", 1);
      yield* earlier("event-5", 0);
      expect(yield* deliver("acc-1", "event-4")).toBe(204);
      expect(yield* deliver("acc-1", "event-5"), "still being handled").toBe(409);
      expect(handled).toEqual([]);
      yield* viewer.advance("601 seconds");
      expect(yield* deliver("acc-1", "event-5"), "its ten minutes ended").toBe(204);
      expect(handled).toEqual([first]);
    }).pipe(Effect.scoped),
);

it.effect(
  "going back to a build from before members had their own claims does not handle an event again",
  () =>
    Effect.gen(function* () {
      const { deliver, viewer } = yield* setUp;
      const earlierBuild = (id: string) =>
        Effect.map(
          Ledger.claim("/webhooks/repository", id).pipe(
            Effect.provideService(SqlClient.SqlClient, viewer.sql),
          ),
          (claimed) => claimed._tag,
        );
      expect(yield* deliver("acc-1", "event-6")).toBe(204);
      expect(yield* earlierBuild("event-6"), "handled for one member").toBe("Handled");
      expect(yield* deliver("acc-2", "event-6"), "the mark is not a claim here").toBe(204);
      expect(handled).toEqual([first, second]);

      const held = yield* Deferred.make<void>();
      gate = held;
      const running = yield* Effect.forkChild(deliver("acc-1", "event-7"));
      while (handled.length < 3) yield* Effect.yieldNow;
      expect(yield* earlierBuild("event-7"), "still being handled").toBe("Handling");
      yield* Deferred.succeed(held, undefined);
      expect(yield* Fiber.join(running)).toBe(204);
      expect(yield* earlierBuild("event-7")).toBe("Handled");
      expect(yield* earlierBuild("event-8"), "an event no one handled").toBe("Claimed");
    }).pipe(Effect.scoped),
);

it.effect(
  "marks for older builds are kept to 1000, failed ones too, and never push out a claim such a build made",
  () =>
    Effect.gen(function* () {
      const { deliver, viewer } = yield* setUp;
      yield* deliver("acc-1", "creates the table");
      yield* viewer.sql`WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 999)
        INSERT INTO apps_webhook_claims (path, id, claim, claimed_at, handled)
        SELECT '/webhooks/repository', 'older-' || i, 'earlier',
          (SELECT max(claimed_at) FROM apps_webhook_claims) - 1000 + i, 1 FROM n`;
      yield* viewer.sql`WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 1499)
        INSERT INTO apps_webhook_claims (path, id, claim, claimed_at, handled)
        SELECT '/webhooks/repository', 'mark-' || i, 'members',
          (SELECT max(claimed_at) FROM apps_webhook_claims) - 700000 + i, i % 2 FROM n`;
      expect(yield* deliver("acc-1", "event-9")).toBe(204);
      handled.length = 0;
      expect(yield* deliver("acc-1", "older-0"), "the oldest claim still answers").toBe(204);
      expect(handled).toEqual([]);
      const kept = yield* viewer.sql<{ readonly marks: number }>`SELECT count(*) AS marks
        FROM apps_webhook_claims WHERE path = '/webhooks/repository' AND claim = 'members'`;
      expect(kept[0]?.marks).toBe(1000);
    }).pipe(Effect.scoped),
);
