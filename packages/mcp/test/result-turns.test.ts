import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Cause, Effect, Exit, Fiber, Schema, Scope } from "effect";
import {
  megabyte,
  turnedCalls,
  turnLimits,
  unpackMillis,
  type TurnedCall,
} from "../testing/turn-calls.ts";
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
  "large-answers-wait-to-be-unpacked": property(
    {
      arriving: Schema.Array(
        Schema.Struct({
          megabytes: Schema.Literals([0.1, 0.1, 2, 4, 9, 12]),
          from: Schema.Literals(["call", "call", "program"]),
          ends: Schema.Literals(["answers", "answers", "answers", "fails"]),
          sends: Schema.Literals([0, 200, 600]),
          leaves: Schema.Literals([false, false, false, true]),
        }),
      ).check(Schema.isBetweenLength(4, 24)),
    },
    ({ arriving }) =>
      Effect.gen(function* () {
        const { seen, start, pass } = yield* turnedCalls;
        const answer = { ...large, tool: "mixed", takes: 100, sends: 0, arrives: true } as const;
        for (const input of ["a", "b", "c"]) {
          const known = yield* start({ ...answer, input, megabytes: 0.1 });
          yield* pass(answer.takes);
          yield* Fiber.join(known.fiber);
        }
        const calls = [];
        for (const [at, { leaves, ...call }] of arriving.entries()) {
          const begun = yield* start({ ...answer, ...call, input: `new ${at}` });
          expect(begun.asked.started).toBe(true);
          calls.push({ ...begun, ...call, leaves });
        }
        yield* pass(answer.takes);
        for (const { asked, ends, fiber, leaves, megabytes } of calls) {
          if (megabytes < 1 && ends === "answers") expect(asked.finished).toBe(true);
          if (leaves) yield* Fiber.interrupt(fiber);
        }
        for (const _step of Array.from({ length: 50 })) yield* pass(500);
        for (const { asked, ends, fiber, leaves } of calls) {
          if (leaves) continue;
          const exit = yield* Fiber.await(fiber);
          expect(Exit.isSuccess(exit)).toBe(ends === "answers");
          expect(asked.finished).toBe(ends === "answers");
        }
        expect(seen.mostUnpacked).toBeLessThanOrEqual(12);
        expect(seen.unpacked).toBe(0);

        const request = yield* Scope.make();
        const together = yield* Effect.forEach(["one", "two", "three"], (input) =>
          start({ ...answer, tool: "request", input, megabytes: 9, request }),
        );
        yield* pass(answer.takes + 3 * unpackMillis);
        expect(together.every(({ asked }) => asked.finished)).toBe(true);
        const behind = yield* start({ ...answer, tool: "behind", megabytes: 9 });
        yield* pass(answer.takes + turnLimits.waitMillis - 1);
        expect(behind.asked.finished).toBe(false);
        yield* pass(1 + unpackMillis);
        expect(behind.asked.finished).toBe(true);
        expect(behind.fiber.pollUnsafe()).toBeDefined();
        yield* Scope.close(request, Exit.void);

        const stream = yield* turnedCalls;
        const inARow = yield* Effect.forEach(["one", "two", "three"], (input) =>
          stream.start({ ...answer, tool: "stream", input, megabytes: 12 }),
        );
        yield* pass(answer.takes);
        for (const at of inARow.keys()) {
          yield* pass(unpackMillis);
          expect(inARow.filter(({ asked }) => asked.finished).length).toBe(at + 1);
        }

        const first = yield* turnedCalls;
        const clip = { ...answer, tool: "clip", megabytes: 12, sends: 5_000 } as const;
        for (const known of [clip, { ...answer, tool: "file", megabytes: 4 }]) {
          const begun = yield* first.start(known);
          yield* pass(10_000);
          yield* Fiber.join(begun.fiber);
        }
        const [ahead, next] = [yield* first.start(clip), yield* first.start(clip)];
        yield* pass(answer.takes + unpackMillis);
        expect([ahead, next].map(({ asked }) => [asked.started, asked.finished])).toEqual([
          [true, true],
          [false, false],
        ]);
        const files = yield* Effect.forEach(["a", "b", "c", "d", "e"], (input) =>
          first.start({ ...answer, tool: "file", input, megabytes: 4, sends: 60_000 }),
        );
        yield* pass(turnLimits.guessMillis - answer.takes);
        expect(files.filter(({ asked }) => asked.started).length).toBeLessThanOrEqual(2);
        yield* Effect.forEach([ahead, next, ...files], ({ fiber }) => Fiber.interrupt(fiber));

        const second = yield* turnedCalls;
        const file = { ...answer, tool: "file", megabytes: 4 };
        const known = yield* second.start(file);
        yield* pass(1_000);
        yield* Fiber.join(known.fiber);
        const sending = yield* second.start({
          ...answer,
          tool: "sent",
          megabytes: 5,
          sends: 5_000,
        });
        const surprise = yield* second.start({ ...clip, from: "program", sends: 0 });
        yield* pass(answer.takes + unpackMillis);
        expect([sending, surprise].map(({ asked }) => asked.finished)).toEqual([true, false]);
        expect((yield* second.start(file)).asked.started).toBe(true);
        yield* pass(10_000);
        yield* Fiber.join(surprise.fiber);

        const third = yield* turnedCalls;
        const both = yield* Scope.make();
        const held = yield* third.start({ ...answer, tool: "sent", megabytes: 6, sends: 5_000 });
        yield* pass(answer.takes + unpackMillis);
        const siblings = yield* Effect.forEach(["one", "two"], (input) =>
          third.start({ ...large, tool: "pair", input, megabytes: 7, sends: 0, request: both }),
        );
        yield* pass(large.takes);
        expect(siblings.map(({ fiber }) => fiber.pollUnsafe())).toEqual([undefined, undefined]);
        yield* pass(5_000);
        yield* Effect.forEach([held, ...siblings], ({ fiber }) => Fiber.join(fiber));
        yield* Scope.close(both, Exit.void);

        const fourth = yield* turnedCalls;
        const gone = yield* fourth.start({ ...answer, tool: "gone", megabytes: 0.1 });
        yield* pass(answer.takes);
        yield* Fiber.join(gone.fiber);
        yield* gone.asked.arrive(12 * megabyte);
        const after = yield* fourth.start({ ...answer, tool: "after", megabytes: 12 });
        yield* pass(answer.takes + unpackMillis);
        expect(after.asked.finished).toBe(true);
        yield* Fiber.interrupt(after.fiber);
      }).pipe(Effect.scoped),
    { runs: 60 },
  ),
});
