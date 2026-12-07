import { expect } from "@effect/vitest";
import { makeControlledClock, property, tests } from "@executor-js/lab";
import { Clock, Effect, Exit, Schema, Scope } from "effect";
import { StorageError } from "../src/contracts/shared.ts";
import { WebhookSourceHost } from "../src/contracts/webhooks.ts";
import { startScheduleWorker } from "../src/implementation/schedule-worker.ts";
import declarations from "./webhook-sweep.verifies.ts";

const Pass = Schema.Literals(["more", "idle", "fails", "dies"]);
type Pass = typeof Pass.Type;

const outcome = (pass: Pass): Effect.Effect<boolean, StorageError> =>
  pass === "more"
    ? Effect.succeed(true)
    : pass === "idle"
      ? Effect.succeed(false)
      : pass === "fails"
        ? Effect.fail(new StorageError())
        : Effect.die(new Error("the pass died"));

tests(declarations, {
  "outlives-a-failed-pass": property(
    { passes: Schema.Array(Pass).check(Schema.isBetweenLength(1, 6)) },
    ({ passes }) =>
      Effect.gen(function* () {
        const clock = yield* makeControlledClock(0);
        const ran: Array<Pass> = [];
        const engine = {
          scheduler: {
            tick: () => Effect.void,
            recover: () => Effect.void,
            nextWake: Effect.succeed(null),
          },
          [WebhookSourceHost]: {
            tick: () =>
              Effect.suspend(() => {
                const pass = passes[ran.length] ?? "idle";
                ran.push(pass);
                return outcome(pass);
              }),
          },
        };
        const scope = yield* Scope.make();
        yield* startScheduleWorker(engine, () => Effect.void, {
          runner: "sweep",
          concurrency: 1,
          pollMilliseconds: 1_000,
        }).pipe(Scope.provide(scope), Effect.provideService(Clock.Clock, clock.clock));
        yield* clock.advance("1 minute");
        expect(ran.slice(0, passes.length)).toEqual(passes);
        expect(ran.length).toBeGreaterThan(passes.length);
        yield* Scope.close(scope, Exit.void);
        expect(yield* clock.pending).toEqual([]);
      }),
  ),
});
