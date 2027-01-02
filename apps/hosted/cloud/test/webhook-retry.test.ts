import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Exit, Fiber, Schema } from "effect";
import {
  busyObject,
  callbackAnswer,
  cloudWebhooks,
  deliveryUrl,
  fullQueue,
  heldDeliveries,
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
  "a-restarted-object-takes-the-delivery": property({}, () =>
    Effect.gen(function* () {
      const object = busyObject(({ attempt }) => (attempt === 1 ? "ending" : "answered"));
      const start = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
      const [answer] = yield* object.burst(1);
      expect(answer).toMatchObject({ outcome: "answered", recorded: undefined });
      expect(object.received).toHaveLength(2);
      const [first, second] = object.received;
      expect((second?.at ?? 0) - (first?.at ?? 0)).toBeGreaterThanOrEqual(200);
      expect((answer?.at ?? Infinity) - start).toBeLessThanOrEqual(300);

      for (const failure of unclear) {
        const fails = busyObject(({ attempt }) => (attempt === 1 ? "ending" : failure));
        expect(yield* fails.burst(1)).toMatchObject([{ outcome: "failed" }]);
        expect(fails.received).toHaveLength(2);
      }
      const stays = busyObject(() => "ending");
      const from = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
      expect(yield* stays.burst(1)).toMatchObject([{ outcome: "not received" }]);
      expect(stays.received.filter(({ at }) => at < from + limits.shortestWaitMs)).toHaveLength(2);
    }),
  ),
  "only-the-object-queue-refuses": property({}, () =>
    Effect.gen(function* () {
      for (const refusal of [fullQueue, "turned-away"] as const) {
        const refused = busyObject(() => refusal);
        expect(yield* refused.burst(1)).toMatchObject([{ outcome: "not received" }]);
      }
      const claims = { reason: "overloaded", message: fullQueue.message, notSent: true };
      for (const app of [
        { ok: false, ...claims },
        { ok: false, error: { _tag: "RuntimeProtocolFailed", ...claims } },
      ]) {
        const object = busyObject(() => ({ app }));
        expect(yield* object.burst(1)).toMatchObject([{ outcome: "failed", recorded: undefined }]);
        expect(object.received).toHaveLength(1);
      }
    }),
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
  "a-late-delivery-runs-once-more": property({}, () =>
    Effect.gen(function* () {
      for (const outcome of ["answered", "refused", "unclear"] as const) {
        const cloud = yield* cloudWebhooks(({ last }) => (last ? outcome : "refused"));
        const sending = yield* cloud.deliver({ body: '{"n":1}' });
        yield* cloud.advance(limits.longestWaitMs);
        const answer = yield* Fiber.join(sending);
        expect(answer.status).toBe(504);
        expect(answer.body).toContain("may have handled it already");
        expect(cloud.received.map(({ last }) => last)).toEqual([false, false]);
        yield* cloud.advance("2 minutes");
        const [first, second, third, ...more] = cloud.received;
        expect(more).toEqual([]);
        expect(third).toMatchObject({ last: true, body: first?.body, headers: first?.headers });
        const waited = (third?.at ?? 0) - (second?.at ?? 0);
        expect(waited).toBeGreaterThanOrEqual(limits.shortestLateWaitMs);
        expect(waited).toBeLessThanOrEqual(limits.longestLateWaitMs);
        expect(cloud.repeated).toEqual([deliveryUrl]);
        expect(cloud.recorded).toEqual([
          "refused",
          { answered: "late-answered", refused: "late-refused", unclear: "late-failed" }[outcome],
        ]);
        expect(cloud.lost).toEqual([]);
      }

      const lost = yield* cloudWebhooks(() => "refused", limits, "loses");
      const sending = yield* lost.deliver();
      yield* lost.advance("2 minutes");
      expect((yield* Fiber.join(sending)).status).toBe(504);
      expect(lost.lost).toEqual(["late-failed"]);
    }).pipe(Effect.scoped),
  ),
  "only-a-clear-github-refusal-is-tried-late": property({}, () =>
    Effect.gen(function* () {
      const answerTo = (
        cloud: Effect.Success<ReturnType<typeof cloudWebhooks>>,
        options?: Parameters<typeof cloud.deliver>[0],
      ) =>
        Effect.gen(function* () {
          const sending = yield* cloud.deliver(options);
          yield* cloud.advance("2 minutes");
          return (yield* Fiber.join(sending)).status;
        });
      const unclear = yield* cloudWebhooks(() => "unclear");
      expect(yield* answerTo(unclear)).toBe(503);
      expect(unclear.received).toHaveLength(1);

      let tries = 0;
      const later = yield* cloudWebhooks(() => ((tries += 1) === 1 ? "refused" : "unclear"));
      expect(yield* answerTo(later)).toBe(503);
      expect(later.received).toHaveLength(2);

      const marked = yield* cloudWebhooks(() => "refused");
      expect(yield* answerTo(marked, { headers: { "x-executor-late-delivery": "1" } })).toBe(503);
      expect(marked.received).toHaveLength(1);
      expect(marked.received[0]?.headers).not.toHaveProperty("x-executor-late-delivery");

      const other = yield* cloudWebhooks(() => "refused");
      expect(yield* answerTo(other, { sender: "Go-http-client/1.1" })).toBe(503);
      expect(other.repeated).toEqual([]);
    }).pipe(Effect.scoped),
  ),
  "a-delivery-outlives-its-sender": property({}, () =>
    Effect.forEach([Exit.succeed("answered"), Exit.fail("failed"), Exit.die("broken")], (end) =>
      Effect.gen(function* () {
        const requests = yield* heldDeliveries();
        const answer = yield* requests.deliver(end, "1000");
        expect(requests.held).toEqual(["held"]);
        expect(yield* answer).toEqual(end);
        expect(requests.held).toEqual(["held", "let go"]);
      }).pipe(Effect.scoped),
    ),
  ),
  "held-deliveries-stay-bounded": property(
    {
      deliveries: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 12 })),
      size: Schema.Literals([0, 1_000, 4_000, 10_001]),
      announced: Schema.Literals(["its size", "nothing", "", "-4000", "1e3", "0x10"]),
    },
    ({ deliveries, size, announced }) =>
      Effect.gen(function* () {
        const requests = yield* heldDeliveries({ ...limits, maxHeld: 5, maxHeldChars: 10_000 });
        const answered = Exit.succeed("answered");
        const clear = announced === "its size";
        const unclear = announced === "nothing" ? undefined : announced;
        const deliver = requests.deliver(answered, clear ? `${size}` : unclear);
        const fit = clear ? Math.min(5, size === 0 ? 5 : Math.floor(10_000 / size)) : 0;
        for (const _ of [1, 2]) {
          const answers = yield* Effect.forEach(Array.from({ length: deliveries }), () => deliver);
          expect(requests.held).toEqual(
            Array.from({ length: Math.min(fit, deliveries) }, () => "held"),
          );
          expect(yield* Effect.forEach(answers, (answer) => answer)).toEqual(
            answers.map(() => answered),
          );
          requests.held.length = 0;
        }
      }).pipe(Effect.scoped),
  ),
  "a-delivery-cut-off-anywhere-keeps-no-place": property(
    { steps: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 80 })) },
    ({ steps }) =>
      Effect.gen(function* () {
        const requests = yield* heldDeliveries({ ...limits, maxHeld: 1 });
        yield* requests.cutOffAfter(steps);
        const before = [...requests.held];
        const answer = yield* requests.deliver(Exit.succeed("answered"), "1000");
        expect(before).toEqual(before.length === 0 ? [] : ["held", "let go"]);
        expect(requests.held.slice(before.length)).toEqual(["held"]);
        yield* answer;
      }).pipe(Effect.scoped),
    { runs: 80 },
  ),
  "a-held-delivery-leaves-with-its-place": property({}, () =>
    Effect.gen(function* () {
      const requests = yield* heldDeliveries({ ...limits, maxHeld: 1 });
      const answered = Exit.succeed("answered");
      const first = yield* requests.deliver(answered, "1000");
      yield* requests.advance(limits.heldEndsMs - 1);
      const second = yield* requests.deliver(answered, "1000");
      expect(requests.held).toEqual(["held"]);
      yield* requests.advance(1);
      expect(requests.held).toEqual(["held", "let go"]);
      const third = yield* requests.deliver(answered, "1000");
      expect(requests.held).toEqual(["held", "let go", "held"]);
      for (const answer of [first, second, third]) expect(yield* answer).toEqual(answered);
      expect(requests.held).toEqual(["held", "let go", "held", "let go"]);
    }).pipe(Effect.scoped),
  ),
  "late-deliveries-stay-bounded": property({}, () =>
    Effect.gen(function* () {
      const small = {
        ...limits,
        maxLate: 5,
        maxLateChars: 10_000,
        shortestLateWaitMs: 2 * limits.longestWaitMs,
        longestLateWaitMs: 2 * limits.longestWaitMs + 1,
      };
      const cloud = yield* cloudWebhooks(({ last }) => (last ? "answered" : "refused"), small);
      const burst = (size: number) =>
        Effect.gen(function* () {
          const sending = yield* Effect.forEach(Array.from({ length: 20 }), () =>
            cloud.deliver({ body: "x".repeat(size) }),
          );
          yield* cloud.advance(limits.longestWaitMs);
          const answers = yield* Effect.forEach(sending, Fiber.join);
          return answers.filter(({ status }) => status === 504).length;
        });
      expect(yield* burst(1_000)).toBe(5);
      expect(yield* burst(1_000)).toBe(0);
      yield* cloud.advance("1 minute");
      expect(yield* burst(4_000)).toBe(2);
      yield* cloud.advance("1 minute");
      expect(cloud.recorded.filter((outcome) => outcome === "late-answered")).toHaveLength(
        cloud.repeated.length,
      );

      const full = { ...limits, maxWaiting: 1 };
      const stuck = yield* cloudWebhooks(() => "refused", full, "refuses");
      for (const _ of [1, 2]) {
        const sending = yield* stuck.deliver();
        yield* stuck.advance(limits.longestWaitMs);
        expect((yield* Fiber.join(sending)).status).toBe(500);
      }
      expect(stuck.received).toHaveLength(4);
    }).pipe(Effect.scoped),
  ),
});
