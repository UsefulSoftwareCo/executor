import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect, Exit, Fiber } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";
import { accounts, app, ids, seen } from "./index.ts";

const service = HttpClient.make((request) =>
  Effect.succeed(
    HttpClientResponse.fromWeb(
      request,
      request.url.endsWith("/me")
        ? Response.json({ id: "ext-42" })
        : new Response(null, { status: 404 }),
    ),
  ),
);

const start = Testing.make(app, {
  http: service,
  tokens: {
    "service:u1": { token: "t1", label: "Work" },
    "service:u2": "t2",
    "service:u3": { token: "t3", label: "Slow" },
  },
});

it.effect("link runs the check first and gives the hook the account's label", () =>
  Effect.gen(function* () {
    seen.length = 0;
    const test = yield* start;
    yield* test.link("service:u1");
    expect(seen).toEqual([
      { kind: "link", cause: "link", label: "Work", externalId: "ext-42", token: "t1" },
    ]);
    yield* test.link("service:u2", { externalId: "given" });
    expect(seen.at(-1)).toMatchObject({ label: "Default", externalId: "given" });
  }).pipe(Effect.scoped),
);

it.effect("a hook fires only for a linked account", () =>
  Effect.gen(function* () {
    const test = yield* start;
    expect(Exit.isFailure(yield* Effect.exit(test.link("service:u9")))).toBe(true);
  }).pipe(Effect.scoped),
);

it.effect("unlink runs while the token works, then ends the link", () =>
  Effect.gen(function* () {
    seen.length = 0;
    const test = yield* start;
    yield* test.unlink("service:u1");
    expect(seen).toEqual([
      { kind: "unlink", cause: "unlink", label: "Work", externalId: null, token: "t1" },
    ]);
    expect((yield* test.fetch("/token?user=u1", { as: "u1" })).status).toBe(404);
    const still = yield* test.fetch("/token?user=u2", { as: "u2" });
    expect(yield* Effect.promise(() => still.text())).toBe("t2");
  }).pipe(Effect.scoped),
);

it.effect("redeploy offers every linked account to the link hook; leave unlinks a member's", () =>
  Effect.gen(function* () {
    seen.length = 0;
    const test = yield* Testing.make(app, {
      http: service,
      tokens: { "service:u1": "t1", "service:u2": "t2" },
    });
    yield* test.redeploy;
    expect(seen.map((event) => [event.kind, event.cause, event.token])).toEqual([
      ["link", "deploy", "t1"],
      ["link", "deploy", "t2"],
    ]);
    yield* test.leave("u2");
    expect(seen.at(-1)).toMatchObject({ kind: "unlink", token: "t2" });
    expect((yield* test.fetch("/token?user=u2", { as: "u2" })).status).toBe(404);
  }).pipe(Effect.scoped),
);

it.effect("a hook that does not answer fails after 30 seconds", () =>
  Effect.gen(function* () {
    const test = yield* start;
    const linking = yield* Effect.forkChild(Effect.exit(test.link("service:u3")));
    yield* TestClock.adjust("31 seconds");
    expect(Exit.isFailure(yield* Fiber.join(linking))).toBe(true);
  }).pipe(Effect.scoped),
);

it.effect(
  "a hook's account carries Executor's id for it, the same in its link and unlink hooks, and each declared slot carries its name",
  () =>
    Effect.gen(function* () {
      ids.length = 0;
      const test = yield* start;
      yield* test.link("service:u1");
      yield* test.link("service:u2");
      yield* test.unlink("service:u1");
      const [first, second, unlinked] = ids;
      expect(first?.kind).toBe("link");
      expect(first?.id).toEqual(expect.any(String));
      expect(second?.id, "another member's account has its own id").not.toBe(first?.id);
      expect(unlinked, "the unlink hook sees the id the link hook saw").toEqual({
        kind: "unlink",
        id: first?.id,
      });
      expect(accounts.user.service.name).toBe("service");
    }).pipe(Effect.scoped),
);
