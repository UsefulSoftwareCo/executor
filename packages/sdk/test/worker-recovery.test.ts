import { expect } from "@effect/vitest";
import { makeControlledClock, property, tests } from "@executor-js/lab";
import { Cause, Clock, Effect, Logger, Schema, type Scope } from "effect";
import { StorageError } from "../src/contracts/shared.ts";
import { WebhookSourceHost } from "../src/contracts/webhooks.ts";
import { deliverEvents } from "../src/implementation/event-worker.ts";
import { repeatEvery } from "../src/implementation/repeating-job.ts";
import { startScheduleWorker } from "../src/implementation/schedule-worker.ts";
import declarations from "./worker-recovery.verifies.ts";

const Pass = Schema.Literals(["more", "idle", "fails", "dies", "mixed", "interrupted"]);
type Pass = typeof Pass.Type;

const outcome = (pass: Pass): Effect.Effect<boolean, StorageError> => {
  switch (pass) {
    case "more":
      return Effect.succeed(true);
    case "idle":
      return Effect.succeed(false);
    case "fails":
      return Effect.fail(new StorageError());
    case "dies":
      return Effect.die(new Error("the pass died"));
    case "mixed":
      return Effect.failCause(
        Cause.combine(Cause.fail(new StorageError()), Cause.die(new Error("cleanup died"))),
      );
    case "interrupted":
      return Effect.interrupt;
  }
};

const recovery = <E>(
  start: (pass: Effect.Effect<boolean, StorageError>) => Effect.Effect<unknown, E, Scope.Scope>,
  delay: (pass: Pass) => number,
  verifyCauses = false,
) =>
  property(
    { passes: Schema.Array(Pass).check(Schema.isBetweenLength(1, 6)) },
    ({ passes }) =>
      Effect.gen(function* () {
        const clock = yield* makeControlledClock(0);
        const steps: readonly Pass[] = ["idle", ...passes];
        const times: number[] = [];
        const pass = Effect.gen(function* () {
          const next = steps[times.length];
          times.push(yield* Clock.currentTimeMillis);
          if (next === undefined) return false;
          return yield* outcome(next);
        });
        const expected = [0];
        let elapsed = 0;
        for (const step of steps) {
          elapsed += delay(step);
          expected.push(elapsed);
        }
        const observe = Effect.gen(function* () {
          yield* clock.sleeping(delay("idle"));
          yield* clock.advance(elapsed);
        });
        const warnings: Cause.Cause<unknown>[] = [];
        const logger = Logger.make(({ cause, logLevel }) => {
          if (logLevel === "Warn") warnings.push(cause);
        });
        const completed = yield* Effect.raceFirst(
          observe.pipe(Effect.as(true)),
          start(pass).pipe(Effect.andThen(Effect.never), Effect.exit, Effect.as(false)),
        ).pipe(
          Effect.provideService(Clock.Clock, clock.clock),
          Effect.provide(Logger.layer([logger])),
          Effect.scoped,
        );
        expect(completed).toBe(true);
        expect(times).toEqual(expected);
        if (verifyCauses) {
          const failures = steps.filter((step) => step !== "more" && step !== "idle");
          expect(
            warnings.map((cause) => [
              Cause.hasFails(cause),
              Cause.hasDies(cause),
              Cause.hasInterrupts(cause),
            ]),
          ).toEqual(
            failures.map((step) => [
              step === "fails" || step === "mixed",
              step === "dies" || step === "mixed",
              step === "interrupted",
            ]),
          );
        }
        expect(yield* clock.pending).toEqual([]);
      }),
    {
      regressions: {
        "consecutive full batches": { passes: ["more", "more"] },
        "failed cleanup followed by interrupted work": { passes: ["mixed", "interrupted"] },
      },
    },
  );

tests(declarations, {
  "event-delivery": recovery(
    (pass) => deliverEvents({ events: { deliver: () => pass } }),
    (step) => (step === "more" ? 0 : 2_000),
  ),
  "repeating-job": recovery(
    (pass) => pass.pipe(repeatEvery("1 second", "The job failed", { logCause: true })),
    () => 1_000,
    true,
  ),
  "webhook-sweep": recovery(
    (pass) =>
      startScheduleWorker(
        {
          scheduler: {
            tick: () => Effect.void,
            run: () => Effect.void,
            recover: () => Effect.void,
            endExpired: () => Effect.void,
            nextWake: Effect.succeed(null),
          },
          [WebhookSourceHost]: { tick: () => pass, due: () => Effect.succeed(false) },
        },
        () => Effect.void,
        { runner: "sweep", concurrency: 1, pollMilliseconds: 1_000 },
      ),
    (step) => (step === "more" ? 0 : 5_000),
  ),
});
