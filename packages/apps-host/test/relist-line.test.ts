import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Fiber, Schema } from "effect";
import { relistTurnLimits } from "../src/node/relist-turns.ts";
import { makeLine } from "../testing/relist-line.ts";
import declarations from "./relist-line.verifies.ts";

const { turnMs, quietMs, longestWaitMs } = relistTurnLimits;

const App = Schema.Literals(["a", "b", "c", "d", "e", "f", "g", "h"]);
const Step = Schema.Union([
  Schema.Struct({
    step: Schema.Literal("find"),
    apps: Schema.Array(App).check(Schema.isMinLength(1), Schema.isMaxLength(8)),
    lasts: Schema.Literals([0, 400, 1_000, 1_700, "forever", "crashes"]),
  }),
  Schema.Struct({
    step: Schema.Literals(["call", "call"]),
    lasts: Schema.Literals([0, 100, 2_000, 20_000, "forever", "fails"]),
    cancelled: Schema.Literals(["no", "no", "at once", "later"]),
  }),
  Schema.Struct({ step: Schema.Literal("cancel"), call: Schema.Literals([0, 1, 2, 3]) }),
  Schema.Struct({
    step: Schema.Literal("clock"),
    by: Schema.Literals([-3_600_000, -2_500, 2_500, 3_600_000]),
  }),
  Schema.Struct({
    step: Schema.Literals(["pass", "pass"]),
    millis: Schema.Literals([1, 100, 999, 1_000, 1_999, 2_000, 3_000, 9_000]),
  }),
]);

tests(declarations, {
  "the-last-of-many-starts-in-time": property(
    {},
    () =>
      Effect.gen(function* () {
        for (const [count, within] of [
          [57, 117_000],
          [200, 403_000],
        ] as const) {
          const line = yield* makeLine;
          const begun = yield* line.call("forever");
          yield* line.pass(quietMs);
          const apps = Array.from({ length: count }, (_, index) => `app ${index}`);
          yield* Effect.forEach(apps, (app) => line.find(app, "forever"));
          const from = line.waiting[0]!.joined;
          yield* line.passSteps(within);
          expect(line.turns).toHaveLength(count);
          expect(line.turns.at(-1)!.at - from).toBeLessThanOrEqual(within);
          expect(line.turns[0]!.at - from).toBe(longestWaitMs);
          yield* Fiber.interrupt(begun);
          yield* line.stop;
        }
      }),
    { runs: 1 },
  ),
  "whatever-happens-the-line-moves-on": property(
    {
      steps: Schema.Array(Step).check(Schema.isMinLength(4), Schema.isMaxLength(40)),
      busy: Schema.Boolean,
      stops: Schema.Boolean,
    },
    ({ steps, busy, stops }, { trace, reached }) =>
      Effect.gen(function* () {
        const line = yield* makeLine;
        const calls: Array<Effect.Success<ReturnType<typeof line.call>>> = [];
        if (busy) calls.push(yield* line.call("forever"));
        for (const step of steps) {
          if (step.step === "find") for (const app of step.apps) yield* line.find(app, step.lasts);
          else if (step.step === "call") {
            const call = yield* line.call(step.lasts);
            if (step.cancelled === "at once") yield* Fiber.interrupt(call);
            else calls.push(call);
            yield* line.pass(0);
            if (step.cancelled === "later") yield* Fiber.interrupt(call);
          } else if (step.step === "cancel") {
            const call = calls[step.call];
            if (call !== undefined) yield* Fiber.interrupt(call);
          } else if (step.step === "clock") {
            line.moveClock(step.by);
            if (line.waiting.length > 0) reached("the clock moved while apps waited");
          } else yield* line.pass(step.millis);
          trace({ step, waiting: line.waiting.length, turns: line.turns.length });
        }
        if (stops) {
          if (line.waiting.length > 0) reached("stopped with apps in line");
          yield* line.stop;
          const before = line.turns.length;
          yield* line.passStopped(600_000);
          expect(line.turns).toHaveLength(before);
          return;
        }
        for (const call of calls) yield* Fiber.interrupt(call);
        yield* line.drain;
        yield* line.pass(turnMs);
        yield* line.find("one more", 0);
        yield* line.pass(quietMs - 1);
        expect(line.turns.at(-1)?.app).not.toBe("one more");
        yield* line.pass(1);
        expect(line.turns.at(-1)?.app).toBe("one more");
        for (const { why, ended } of line.turns) {
          reached(why);
          if (ended === Number.POSITIVE_INFINITY) reached("a listing that never ended");
        }
      }),
    {
      runs: 300,
      mustReach: [
        "quiet",
        "waited",
        "a listing that never ended",
        "the clock moved while apps waited",
        "stopped with apps in line",
      ],
    },
  ),
});
