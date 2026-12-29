import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import {
  busyObject,
  callbackAnswer,
  fullQueue,
  limits,
  refusalThroughRunner,
  waitsFor,
} from "../testing/turned-away-deliveries.ts";
import declarations from "./webhook-retry.verifies.ts";

const unclear = [
  {
    message: "Durable Object storage operation exceeded timeout which caused object to be reset.",
    overloaded: true,
  },
  { ...fullQueue, remote: true },
  { ...fullQueue, overloaded: false },
  { message: "Durable Object reset because its code was updated.", retryable: true },
  { message: "Network connection lost.", retryable: true },
  { message: "Durable Object exceeded its CPU time limit and was reset.", remote: true },
  { message: "internal error; reference = 0" },
];

tests(declarations, {
  "a-refused-delivery-runs-once": property({}, () =>
    Effect.gen(function* () {
      const recovers = busyObject(({ attempt }) => (attempt === 1 ? fullQueue : "answered"));
      const start = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
      const [answer] = yield* recovers.burst(1);
      expect(answer).toMatchObject({ outcome: "answered", recorded: "answered" });
      const [first, second, ...more] = recovers.received;
      expect(more).toEqual([]);
      const waited = (second?.at ?? 0) - (first?.at ?? 0);
      expect(waited).toBeGreaterThanOrEqual(limits.shortestWaitMs);
      expect(waited).toBeLessThanOrEqual(limits.longestWaitMs);

      const stays = busyObject(() => fullQueue);
      const restart = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
      expect(restart).toBeGreaterThan(start);
      const [refused] = yield* stays.burst(1);
      expect(refused).toMatchObject({ outcome: "not received", recorded: "refused" });
      expect((refused?.at ?? Infinity) - restart).toBeLessThan(10_000);
      expect(stays.received).toHaveLength(2);
    }),
  ),
  "an-unclear-failure-never-runs-again": property({}, () =>
    Effect.forEach(unclear, (failure) =>
      Effect.gen(function* () {
        const object = busyObject(({ attempt }) => (attempt === 1 ? failure : "answered"));
        expect(yield* object.burst(1)).toMatchObject([{ outcome: "failed", recorded: undefined }]);
        expect(object.received).toHaveLength(1);
        const later = busyObject(({ attempt }) => (attempt === 1 ? fullQueue : failure));
        expect(yield* later.burst(1)).toMatchObject([{ outcome: "failed", recorded: "failed" }]);
        expect(later.received).toHaveLength(2);
      }),
    ),
  ),
  "a-burst-stays-within-the-waiting-room": property({}, () =>
    Effect.gen(function* () {
      const small = { ...limits, maxWaiting: 5, maxWaitingChars: 10_000 };
      const run = (chars: number) =>
        Effect.gen(function* () {
          const object = busyObject(
            ({ attempt }) => (attempt === 1 ? fullQueue : "answered"),
            small,
          );
          const outcomes = yield* object.burst(20, chars);
          return outcomes.map(({ recorded }) => recorded).sort();
        });
      const split = (waited: number) => [
        ...Array.from({ length: waited }, () => "answered"),
        ...Array.from({ length: 20 - waited }, () => "no-room"),
      ];
      expect(yield* run(1_000)).toEqual(split(5));
      expect(yield* run(4_000)).toEqual(split(2));

      const left = busyObject(({ attempt }) => (attempt === 1 ? fullQueue : "answered"), small);
      yield* left.abandon(5);
      expect(yield* left.burst(1, 1_000, 5)).toMatchObject([{ recorded: "no-room" }]);
      expect(yield* left.burst(1, 1_000, 6)).toMatchObject([{ recorded: "answered" }]);
    }),
  ),
  "only-github-waits": property({}, () =>
    Effect.sync(() => {
      expect(waitsFor({ "x-github-delivery": "id", "user-agent": "GitHub-Hookshot/1" })).toBe(true);
      expect(waitsFor({ "x-github-delivery": "id", "user-agent": "Go-http-client/1.1" })).toBe(
        false,
      );
      expect(waitsFor({ "user-agent": "Slackbot 1.0" })).toBe(false);
    }),
  ),
  "a-refusal-says-why": property({}, () =>
    Effect.gen(function* () {
      expect(yield* refusalThroughRunner("overloaded")).toEqual({ kept: true });
      const refused = yield* callbackAnswer(false);
      expect(refused.status).toBe(503);
      expect(refused.body).toContain("did not receive this one");
      expect(yield* callbackAnswer(true)).toEqual({ status: 503, body: "" });
    }),
  ),
});
