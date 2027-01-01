import { AnswerAdmission } from "@executor-js/sdk/core";
import { Effect, Exit, Scope } from "effect";
import { TestClock } from "effect/testing";
import { makeResultTurns } from "../src/implementation/result-turns.ts";

export const megabyte = 1_000_000;
export const turnLimits = {
  runningBytes: 20 * megabyte,
  copiesWhileArriving: 2,
  answeringBytes: 10 * megabyte,
  waitMillis: 30_000,
  firstMillis: 1_000,
  guessMillis: 2_000,
  longestMillis: 60_000,
  restMillisPerMegabyte: 10,
};

export const unpackMillis = 20;
const envelopeBytes = 30;

export interface TurnedCall {
  readonly tool: string;
  readonly megabytes: number;
  readonly input?: string;
  readonly from: "call" | "program";
  readonly ends: "answers" | "asks approval" | "fails";
  readonly takes: number;
  readonly sends: number;
  readonly arrives?: boolean;
  readonly request?: Scope.Closeable;
}

export const turnedCalls = Effect.gen(function* () {
  const host = yield* Scope.fork(yield* Effect.scope);
  const inTurn = makeResultTurns(
    {
      singleBytes: 100 * megabyte,
      memoryBytes: 1_000 * megabyte,
      copiesWhileAnswering: 2,
      turns: turnLimits,
    },
    host,
  );
  const seen = {
    ran: 0,
    running: 0,
    mostRunning: 0,
    unsent: 0,
    mostUnsent: 0,
    unpacked: 0,
    mostUnpacked: 0,
  };
  const start = (call: TurnedCall) =>
    Effect.gen(function* () {
      const asked = {
        started: false,
        finished: false,
        arrive: (_bytes: number): Effect.Effect<void> => Effect.void,
      };
      const sent = call.request ?? (yield* Scope.make());
      const work = Effect.gen(function* () {
        asked.started = true;
        asked.arrive = (yield* AnswerAdmission) ?? asked.arrive;
        seen.ran += 1;
        const large = call.megabytes >= 1 && call.ends !== "asks approval" ? call.megabytes : 0;
        seen.running += large;
        seen.mostRunning = Math.max(seen.mostRunning, seen.running);
        yield* Effect.sleep(call.takes).pipe(
          Effect.ensuring(Effect.sync(() => (seen.running -= large))),
        );
        if (call.arrives === true) {
          yield* asked.arrive(call.megabytes * megabyte + envelopeBytes);
          const unpacked = Effect.sync(() => (seen.unpacked -= large));
          seen.unpacked += large;
          seen.mostUnpacked = Math.max(seen.mostUnpacked, seen.unpacked);
          yield* Effect.sleep(large > 0 ? unpackMillis : 0).pipe(
            Effect.onInterrupt(() => unpacked),
          );
          yield* call.from === "call" ? Scope.addFinalizer(sent, unpacked) : unpacked;
        }
        if (call.ends === "fails") return yield* Effect.fail("failed" as const);
        asked.finished = true;
        if (large > 0 && call.from === "call" && call.ends === "answers") {
          seen.unsent += 1;
          seen.mostUnsent = Math.max(seen.mostUnsent, seen.unsent);
          yield* Scope.addFinalizer(
            sent,
            Effect.sync(() => (seen.unsent -= 1)),
          );
        }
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
          Effect.ensuring(call.request === undefined ? Scope.close(sent, Exit.void) : Effect.void),
        ),
        { startImmediately: true },
      );
      return { asked, fiber };
    });
  return {
    seen,
    start,
    closeHost: Scope.close(host, Exit.void),
    pass: (millis: number) => TestClock.adjust(millis),
  };
});
