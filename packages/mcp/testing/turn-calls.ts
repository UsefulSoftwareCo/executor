import { Effect, Scope } from "effect";
import { TestClock } from "effect/testing";
import { makeResultTurns } from "../src/implementation/result-turns.ts";

const megabyte = 1_000_000;
export const turnLimits = {
  runningBytes: 10 * megabyte,
  answeringBytes: 10 * megabyte,
  waitMillis: 30_000,
  firstMillis: 1_000,
  guessMillis: 2_000,
  longestMillis: 60_000,
};

export interface TurnedCall {
  readonly tool: string;
  readonly megabytes: number;
  readonly input?: string;
  readonly from: "call" | "program";
  readonly ends: "answers" | "asks approval" | "fails";
  readonly takes: number;
  readonly sends: number;
}

export const turnedCalls = Effect.gen(function* () {
  const host = yield* Effect.scope;
  const inTurn = makeResultTurns(
    {
      singleBytes: 100 * megabyte,
      memoryBytes: 1_000 * megabyte,
      copiesWhileAnswering: 2,
      turns: turnLimits,
    },
    host,
  );
  const seen = { ran: 0, running: 0, mostRunning: 0 };
  const start = (call: TurnedCall) =>
    Effect.gen(function* () {
      const asked = { started: false, finished: false };
      const sent = yield* Scope.make();
      const work = Effect.gen(function* () {
        asked.started = true;
        seen.ran += 1;
        const large = call.megabytes >= 1 && call.ends !== "asks approval" ? call.megabytes : 0;
        seen.running += large;
        seen.mostRunning = Math.max(seen.mostRunning, seen.running);
        yield* Effect.sleep(call.takes).pipe(
          Effect.ensuring(Effect.sync(() => (seen.running -= large))),
        );
        if (call.ends === "fails") return yield* Effect.fail("failed" as const);
        asked.finished = true;
        return call.ends === "asks approval"
          ? { status: "approval-required" }
          : { status: "completed", value: "x".repeat(call.megabytes * megabyte) };
      });
      const fiber = yield* Effect.forkChild(
        inTurn(
          { app: "app", tool: call.tool, input: { of: call.input ?? "same" } },
          { scope: sent, answersWhole: call.from === "call" },
          work,
        ).pipe(
          Effect.tap(() => Effect.sleep(call.sends)),
          Effect.ensuring(Scope.close(sent, { _tag: "Success", value: undefined } as never)),
        ),
        { startImmediately: true },
      );
      return { asked, fiber };
    });
  return { seen, start, pass: (millis: number) => TestClock.adjust(millis) };
});
