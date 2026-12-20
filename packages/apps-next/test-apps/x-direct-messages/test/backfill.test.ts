import { expect, it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setup } from "./fixture.ts";
import type { FakeX } from "./x-fake.ts";

const history = 1_050;
const window = { limit: 3, windowSeconds: 5 };
const rateLimits = { getDirectMessagesEvents: window };

const pageRequests = (x: FakeX) => x.ledger.filter((entry) => entry.path === "/2/dm_events");

const tokensAsked = (x: FakeX) =>
  pageRequests(x).map((entry) => new URLSearchParams(entry.query).get("pagination_token"));

type Dms = Effect.Success<ReturnType<typeof setup>>["dms"];

const status = (dms: Dms) =>
  dms
    .callTool("backfill_status", {}, { as: "u1" })
    .pipe(
      Effect.map(
        (call) =>
          call.structured as { state: string; complete: boolean; pages: number; events: number },
      ),
    );

const advanceUntil = (
  dms: Dms,
  done: (state: { state: string; complete: boolean; pages: number }) => boolean,
) =>
  Effect.gen(function* () {
    for (let second = 0; second < 600; second++) {
      const now = yield* status(dms);
      if (done(now)) return { ...now, seconds: second };
      yield* dms.advance("1 second");
    }
    return yield* Effect.die(new Error("the backfill did not finish in 10 simulated minutes"));
  });

const expectWithinLimit = (x: FakeX) => {
  const requests = pageRequests(x);
  expect(requests.map((entry) => entry.status).filter((code) => code !== 200)).toEqual([]);
  const asked = tokensAsked(x);
  expect(new Set(asked).size).toBe(asked.length);
};

it.effect(
  "pages through the whole history within the limit, sleeping on the durable clock until it resets",
  () =>
    Effect.gen(function* () {
      const { x, dms } = yield* setup({ messages: history, rateLimits });
      const started = yield* dms.callTool("start_backfill", {}, { as: "u1" });
      expect(started.structured).toMatchObject({ state: "running" });
      const finished = yield* advanceUntil(dms, (now) => now.state === "done");
      expect(finished).toMatchObject({ complete: true, pages: 11, events: history });
      expectWithinLimit(x);
      expect(pageRequests(x)).toHaveLength(11);
      expect(finished.seconds).toBeGreaterThanOrEqual(3 * window.windowSeconds);
      const listed = yield* dms.callTool("list_conversations", {}, { as: "u1" });
      expect(listed.structured).toMatchObject([{ messages: history }]);
      expect(pageRequests(x)).toHaveLength(11);
    }).pipe(Effect.scoped),
);

it.effect(
  "cancelled, it asks X for nothing more; started again, it goes on from the last page",
  () =>
    Effect.gen(function* () {
      const { x, dms } = yield* setup({ messages: history, rateLimits });
      yield* dms.callTool("start_backfill", {}, { as: "u1" });
      yield* advanceUntil(dms, (now) => now.pages >= 4);
      const cancelling = yield* Effect.forkChild(dms.callTool("cancel_backfill", {}, { as: "u1" }));
      yield* dms.advance("5 seconds");
      const cancelled = yield* Fiber.join(cancelling);
      expect(cancelled.structured).toMatchObject({ state: "cancelled", complete: false });
      const asked = pageRequests(x).length;
      yield* dms.advance("2 minutes");
      expect(pageRequests(x)).toHaveLength(asked);
      const resumed = yield* dms.callTool("start_backfill", {}, { as: "u1" });
      expect(resumed.structured).toMatchObject({ state: "running" });
      const finished = yield* advanceUntil(dms, (now) => now.state === "done");
      expect(finished).toMatchObject({ complete: true, pages: 11, events: history });
      expectWithinLimit(x);
      expect(pageRequests(x)).toHaveLength(11);
    }).pipe(Effect.scoped),
);

it.effect(
  "a cancel that arrives while a page read is out answers only once the run has stopped, and X is asked for nothing after it",
  () =>
    Effect.gen(function* () {
      const { x, dms } = yield* setup({ messages: history, rateLimits });
      yield* dms.callTool("start_backfill", {}, { as: "u1" });
      yield* advanceUntil(dms, (now) => now.pages >= 2);
      const held = x.holdPages();
      for (let second = 0; second < 120 && held.arrived() === 0; second++)
        yield* dms.advance("1 second");
      expect(held.arrived(), "a page read reached X and is held there").toBe(1);
      const cancelling = yield* Effect.forkChild(
        dms
          .callTool("cancel_backfill", {}, { as: "u1" })
          .pipe(Effect.map((called) => ({ called, waitingAtAnswer: held.waiting() }))),
      );
      yield* dms.advance("1 second");
      held.release();
      yield* dms.advance("5 seconds");
      const { called, waitingAtAnswer } = yield* Fiber.join(cancelling);
      expect(called.structured).toMatchObject({ state: "cancelled", complete: false });
      expect(waitingAtAnswer, "no page read is still out when the cancel answers").toBe(0);
      const asked = pageRequests(x).length;
      yield* dms.advance("2 minutes");
      expect(pageRequests(x)).toHaveLength(asked);
    }).pipe(Effect.scoped),
);

it.effect(
  "the app stopped while the backfill sleeps picks it up from its database, asking no page twice",
  () =>
    Effect.gen(function* () {
      const database = path.join(mkdtempSync(path.join(tmpdir(), "x-dms-")), "app.sqlite");
      const first = yield* Effect.scoped(
        Effect.gen(function* () {
          const { x, dms } = yield* setup({ messages: history, rateLimits, database });
          yield* dms.callTool("start_backfill", {}, { as: "u1" });
          yield* advanceUntil(dms, (now) => now.pages >= 3);
          return x;
        }),
      );
      const asked = pageRequests(first).length;
      expect(asked).toBeLessThan(11);
      const { x, dms } = yield* setup({ x: first, database });
      const finished = yield* advanceUntil(dms, (now) => now.state === "done");
      expect(finished).toMatchObject({ complete: true, pages: 11, events: history });
      expectWithinLimit(x);
      expect(pageRequests(x)).toHaveLength(11);
    }).pipe(Effect.scoped),
);
