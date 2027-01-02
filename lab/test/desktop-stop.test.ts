import { expect } from "@effect/vitest";
import { makeControlledClock, property, tests } from "@executor-js/lab";
import { Clock, Effect, Option, Schema } from "effect";
import { stopProcess, unclosedOutput, uncaughtErrors } from "../src/implementation/desktop-stop.ts";
import declarations from "./desktop-stop.verifies.ts";

const Behaviour = Schema.Literals(["exits when asked", "never exits", "exited already"]);
type Behaviour = typeof Behaviour.Type;
type Exited = { readonly code: number | null; readonly signal: string | null };

const fakeProcess = (behaviour: Behaviour) => {
  let exited: Exited | undefined;
  let resolve = (_exit: Exited) => {};
  const exit = new Promise<Exited>((done) => {
    resolve = (value) => {
      exited ??= value;
      done(exited);
    };
  });
  if (behaviour === "exited already") resolve({ code: 3, signal: null });
  return {
    exit,
    hasExited: () => exited !== undefined,
    askToQuit: Effect.sync(() => {
      if (behaviour === "exits when asked") resolve({ code: 0, signal: null });
    }),
    kill: () => resolve({ code: null, signal: "SIGKILL" }),
    exited: () => exited,
  };
};

const ErrorText = Schema.String.check(Schema.isPattern(/^[A-Za-z][A-Za-z ._:]{0,40}$/u));

tests(declarations, {
  "a-stop-ends-within-its-limit": property(
    {
      behaviour: Behaviour,
      quitWithinMillis: Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 60_000 })),
    },
    ({ behaviour, quitWithinMillis }) =>
      Effect.gen(function* () {
        const clock = yield* makeControlledClock(0);
        const target = fakeProcess(behaviour);
        const waitedOn = (millis: number) =>
          clock.pending.pipe(
            Effect.map((sleeps) => sleeps.filter((sleep) => sleep.millis === millis).length),
          );
        const [outcome] = yield* Effect.all(
          [
            stopProcess(target, quitWithinMillis),
            Effect.gen(function* () {
              if (behaviour !== "never exits") return;
              expect(
                yield* waitedOn(quitWithinMillis),
                "the stop waits for the exit with its limit",
              ).toBe(1);
              yield* clock.advance(quitWithinMillis);
            }),
          ],
          { concurrency: "unbounded" },
        ).pipe(Effect.provideService(Clock.Clock, clock.clock));
        if (behaviour === "never exits")
          expect(outcome).toEqual({
            kind: "still running",
            killed: Option.some({ code: null, signal: "SIGKILL" }),
          });
        else
          expect(outcome).toEqual({
            kind: "exited",
            exit: { code: behaviour === "exited already" ? 3 : 0, signal: null },
          });
        expect(target.exited()).toBeDefined();
        expect(yield* clock.pending).toEqual([]);
      }),
  ),
  "an-unclosed-output-fails": property(
    {
      closes: Schema.Boolean,
      withinMillis: Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 60_000 })),
    },
    ({ closes, withinMillis }) =>
      Effect.gen(function* () {
        const clock = yield* makeControlledClock(0);
        const closed = closes ? Promise.resolve() : new Promise<void>(() => {});
        const [reported] = yield* Effect.all(
          [
            unclosedOutput(closed, withinMillis, "the limit"),
            Effect.gen(function* () {
              if (closes) return;
              const waiting = (yield* clock.pending).filter(
                (sleep) => sleep.millis === withinMillis,
              );
              expect(waiting.length, "the wait for the output has its limit").toBe(1);
              yield* clock.advance(withinMillis);
            }),
          ],
          { concurrency: "unbounded" },
        ).pipe(Effect.provideService(Clock.Clock, clock.clock));
        if (closes) expect(reported).toEqual(Option.none());
        else {
          expect(Option.isSome(reported), "an output that never closed is reported").toBe(true);
          expect(Option.getOrElse(reported, () => "")).toContain(
            "an uncaught error it wrote last may have been missed",
          );
        }
        expect(yield* clock.pending).toEqual([]);
      }),
  ),
  "uncaught-errors-are-named": property(
    {
      errors: Schema.Array(ErrorText).check(Schema.isBetweenLength(0, 4)),
      closing: Schema.Boolean,
      noise: Schema.Array(ErrorText).check(Schema.isBetweenLength(0, 3)),
    },
    ({ errors, closing, noise }) =>
      Effect.sync(() => {
        const lines = [
          ...noise.map((text) => JSON.stringify({ message: text, level: "INFO", annotations: {} })),
          ...errors.map((error) =>
            JSON.stringify({
              message: "Desktop uncaught exception",
              level: "ERROR",
              annotations: {
                exceptionOrigin: "uncaughtException",
                ...(closing ? { closing: "its log and quit listeners" } : {}),
                error,
              },
            }),
          ),
          "[7360:1231/193744.235006:ERROR:dbus/bus.cc:406] Failed to connect to the bus",
        ];
        expect(uncaughtErrors(lines.join("\r\n"))).toEqual(
          errors.map(
            (error) =>
              `uncaughtException${closing ? ", while closing its log and quit listeners" : ""}: ${error}`,
          ),
        );
      }),
  ),
});
