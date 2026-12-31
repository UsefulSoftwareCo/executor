import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Cause, Effect, Exit, Fiber, Schema } from "effect";
import { turnedCalls, turnLimits, type TurnedCall } from "../testing/turn-calls.ts";
import declarations from "./result-turns.verifies.ts";

const large = {
  tool: "file",
  megabytes: 4,
  from: "call",
  ends: "answers",
  takes: 100,
  sends: 100,
} as const satisfies TurnedCall;
const small = { ...large, tool: "note", megabytes: 0.01 };

const Asked = Schema.Struct({
  does: Schema.Literals(["file", "video", "note", "send"]),
  from: Schema.Literals(["call", "call", "program"]),
  ends: Schema.Literals(["answers", "answers", "answers", "fails"]),
  takes: Schema.Literals([50, 400, 5_000]),
  sends: Schema.Literals([0, 200, 100_000]),
  leaves: Schema.Literals([false, false, false, true]),
  after: Schema.Literals([0, 0, 0, 100, 3_000]),
});
const sizes = { file: 4, video: 12, note: 0.01, send: 4 } as const;

tests(declarations, {
  "large-results-wait-before-they-run": property(
    { asked: Schema.Array(Asked).check(Schema.isBetweenLength(4, 24)) },
    ({ asked }) =>
      Effect.gen(function* () {
        const { seen, start, pass } = yield* turnedCalls;
        for (const tool of ["file", "video", "note"] as const) {
          const first = yield* start({ ...large, tool, megabytes: sizes[tool] });
          yield* pass(500);
          yield* Fiber.join(first.fiber);
        }
        const approved = yield* start({ ...large, tool: "send" });
        yield* pass(500);
        yield* Fiber.join(approved.fiber);
        const asking = { ...large, tool: "send", ends: "asks approval" } as const;
        yield* start(asking);
        yield* pass(500);
        seen.mostRunning = 0;

        const calls = [];
        for (const { does, leaves, after, ...call } of asked) {
          yield* pass(after);
          const ends = does === "send" ? "asks approval" : call.ends;
          const begun = yield* start({ ...call, ends, tool: does, megabytes: sizes[does] });
          if (does === "note" || does === "send") expect(begun.asked.started).toBe(true);
          if (leaves) yield* Fiber.interrupt(begun.fiber);
          else calls.push({ ...begun, ends });
        }
        for (const _step of Array.from({ length: 24 })) yield* pass(10_000);
        for (const { fiber, asked, ends } of calls) {
          expect(fiber.pollUnsafe()).toBeDefined();
          const exit = yield* Fiber.await(fiber);
          if (Exit.isSuccess(exit)) {
            expect(asked.finished).toBe(true);
            expect(exit.value.status === "completed").toBe(ends === "answers");
            continue;
          }
          const failure = Cause.squash(exit.cause);
          if (failure === "failed") expect(asked.started).toBe(true);
          else {
            expect(failure).toMatchObject({ _tag: "ToolNotRunYet" });
            expect(asked.started).toBe(false);
          }
        }
        expect(seen.mostRunning).toBeLessThanOrEqual(12);

        const again = yield* start({ ...large, tool: "video", megabytes: 12 });
        expect(again.asked.started).toBe(true);
        const behind = yield* start(large);
        const note = yield* start(small);
        const approval = yield* start(asking);
        const started = [behind, note, approval].map(({ asked }) => asked.started);
        expect(started).toEqual([false, true, true]);
        yield* Fiber.interrupt(again.fiber);
        yield* pass(0);
        expect(behind.asked.started).toBe(true);
        yield* pass(500);
        yield* Fiber.join(behind.fiber);

        const form = { ...large, tool: "form" };
        yield* start(form);
        yield* pass(500);
        const askingLate = yield* start({ ...form, ends: "asks approval", takes: 400 });
        const full = yield* start({ ...large, tool: "video", megabytes: 12, takes: 5_000 });
        const waits = yield* start(form);
        expect([askingLate, full, waits].map(({ asked }) => asked.started)).toEqual([
          true,
          false,
          false,
        ]);
        yield* pass(400);
        expect([full, waits].map(({ asked }) => asked.started)).toEqual([true, true]);
        yield* pass(10_000);
        for (const { fiber } of [askingLate, full, waits]) yield* Fiber.join(fiber);

        const source = { ...large, tool: "source" };
        for (const input of ["a", "b", "c", "big", "d"]) {
          const read = yield* start({ ...source, input, megabytes: input === "big" ? 9 : 0.1 });
          yield* pass(500);
          yield* Fiber.join(read.fiber);
        }
        const biggest = yield* start({ ...source, input: "big", megabytes: 9, takes: 5_000 });
        const others = yield* Effect.forEach(["e", "f", "g", "h"], (input) =>
          start({ ...source, input, megabytes: 0.1 }),
        );
        expect(others.every(({ asked }) => asked.started)).toBe(true);
        const guess = { ...large, input: "unseen" };
        const guessed = yield* start(guess);
        expect(guessed.asked.started).toBe(false);
        yield* pass(turnLimits.guessMillis);
        expect(guessed.asked.started).toBe(true);
        yield* pass(10_000);
        for (const { fiber } of [biggest, ...others, guessed]) yield* Fiber.join(fiber);

        const crowds = [
          { tool: "new", takes: turnLimits.firstMillis * 2, inputs: ["one"] },
          { tool: "file", takes: 100, inputs: Array.from({ length: 24 }, (_, at) => `file ${at}`) },
        ];
        for (const { tool, takes, inputs } of crowds) {
          seen.mostUnsent = 0;
          const crowd = yield* Effect.forEach(Array.from({ length: 24 }).keys(), (at) =>
            start({ ...large, tool, takes, input: inputs[at % inputs.length] ?? "", sends: 500 }),
          );
          for (const _step of Array.from({ length: 70 })) yield* pass(500);
          expect(crowd.every(({ fiber }) => fiber.pollUnsafe() !== undefined)).toBe(true);
          expect(seen.mostUnsent).toBeLessThanOrEqual(4);
          yield* pass(60_000);
        }

        const answered = yield* start({ ...large, tool: "video", megabytes: 11, sends: 5_000 });
        const next = yield* start(large);
        yield* pass(large.takes);
        yield* pass(5_000);
        expect(answered.fiber.pollUnsafe()).toBeDefined();
        expect(next.asked.started).toBe(false);
        yield* pass(24 * turnLimits.restMillisPerMegabyte);
        expect(next.asked.started).toBe(true);
        yield* pass(10_000);

        const slow = yield* start({ ...large, tool: "video", megabytes: 12, takes: 100_000 });
        const refused = yield* start(large);
        yield* pass(turnLimits.waitMillis);
        const exit = yield* Fiber.await(refused.fiber);
        expect(Exit.isFailure(exit) && String(Cause.squash(exit.cause))).toContain("did not run");
        expect(refused.asked.started).toBe(false);
        yield* pass(100_000);
        yield* Fiber.join(slow.fiber);

        const clip = { ...large, tool: "clip", megabytes: 12, sends: 5_000 };
        for (const before of ["sent", "resting"]) {
          const closing = yield* turnedCalls;
          const first = yield* closing.start({ ...clip, sends: before === "sent" ? 5_000 : 50 });
          yield* pass(clip.takes);
          const next = yield* closing.start(clip);
          yield* pass(60);
          expect(first.fiber.pollUnsafe() === undefined).toBe(before === "sent");
          expect(next.asked.started).toBe(false);
          yield* closing.closeHost;
          yield* pass(0);
          expect(next.asked.started).toBe(true);
          yield* pass(10_000);
          const last = yield* closing.start(clip);
          yield* pass(clip.takes);
          const after = yield* closing.start(clip);
          expect([last, after].map(({ asked }) => asked.started)).toEqual([true, true]);
          yield* pass(10_000);
          for (const { fiber } of [first, next, last, after]) yield* Fiber.join(fiber);
        }

        const closing = yield* turnedCalls;
        const answers = yield* Effect.forEach(["a", "b", "c"], (input) =>
          closing.start({ ...clip, input, megabytes: 4 }),
        );
        yield* pass(clip.takes);
        yield* closing.closeHost;
        yield* pass(clip.sends);
        expect(answers.map(({ fiber }) => fiber.pollUnsafe() !== undefined)).toEqual([
          true,
          true,
          true,
        ]);
      }).pipe(Effect.scoped),
    { runs: 60 },
  ),
  "the-first-answers-tell-the-size": property(
    {
      calls: Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 30 })),
      from: Schema.Literals(["call", "program"]),
      takes: Schema.Literals([50, 400, 1_900, 5_000]),
      first: Schema.Literals(["small", "large", "asks approval", "fails", "leaves"]),
    },
    ({ calls, from, takes, first }) =>
      Effect.gen(function* () {
        const { seen, start, pass } = yield* turnedCalls;
        const megabytes = first === "large" ? 4 : 0.1;
        const call = { ...large, tool: "new", from, takes, megabytes, sends: 0 } as const;
        const crowd = yield* Effect.forEach(Array.from({ length: calls }).keys(), (at) =>
          start({
            ...call,
            input: `new ${at}`,
            ends: at < 4 && (first === "asks approval" || first === "fails") ? first : "answers",
          }),
        );
        const started = () => crowd.filter(({ asked }) => asked.started).length;
        expect(started()).toBe(4);
        const other = yield* start({ ...call, tool: "other" });
        expect(other.asked.started).toBe(true);

        if (first === "leaves") {
          yield* Fiber.interrupt(crowd[0]!.fiber);
          yield* pass(0);
          expect(started()).toBe(5);
        }
        yield* pass(Math.min(takes, turnLimits.guessMillis) - 1);
        expect(started()).toBe(first === "leaves" ? 5 : 4);
        yield* pass(1);
        if (takes > turnLimits.guessMillis) expect(started()).toBe(calls);
        else if (first === "fails") expect(started()).toBe(Math.min(calls, 8));
        else if (first === "large") expect(seen.running).toBeLessThanOrEqual(12);
        else expect(started()).toBe(calls);

        for (const _step of Array.from({ length: 40 })) yield* pass(1_000);
        for (const { asked, fiber } of crowd) {
          const exit = yield* Fiber.await(fiber);
          if (Exit.isFailure(exit) && String(Cause.squash(exit.cause)).includes("did not run"))
            expect(asked.started).toBe(false);
          else expect(asked.started).toBe(true);
        }
        if (first !== "large") expect(started()).toBe(calls);
        yield* Fiber.join(other.fiber);

        const slow = { ...call, tool: "slow", takes: 60_000 } as const;
        yield* Effect.forEach(["a", "b", "c", "d"], (input) => start({ ...slow, input }));
        const copies = yield* Effect.forEach(Array.from({ length: calls }), () =>
          start({ ...slow, input: "copy" }),
        );
        expect(copies.some(({ asked }) => asked.started)).toBe(false);
        yield* pass(turnLimits.guessMillis);
        yield* pass(0);
        expect(copies.filter(({ asked }) => asked.started).length).toBe(4);
      }).pipe(Effect.scoped),
    { runs: 40 },
  ),
});
