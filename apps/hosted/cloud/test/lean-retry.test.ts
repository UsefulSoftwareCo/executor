import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { BuildMemoryExceeded } from "@executor-js/sdk/contracts";
import { Effect, Schema } from "effect";
import { makeBuildAdmission } from "../src/implementation/build-admission.ts";
import { leanAfterMemory, stoppedForMemory } from "../src/implementation/lean-retry.ts";
import declarations from "./lean-retry.verifies.ts";

const turns = (count: number) =>
  Effect.forEach(Array.from({ length: count }), () => Effect.yieldNow, { discard: true });
const Build = Schema.Struct({
  lean: Schema.Boolean,
  startsAfter: Schema.Literals([0, 1, 2, 3]),
  runsFor: Schema.Literals([1, 2, 3, 4]),
});

const Outcome = Schema.Literals([
  "built",
  "Worker exceeded memory limit.",
  "Worker exceeded CPU time limit.",
  "Network connection lost.",
]);

tests(declarations, {
  "memory-only-once": property({ first: Outcome, second: Outcome }, ({ first, second }) =>
    Effect.gen(function* () {
      const builds: Array<boolean> = [];
      const answer = yield* leanAfterMemory((lean) => {
        builds.push(lean);
        const outcome = lean ? second : first;
        if (outcome === "built") return Effect.succeed("built");
        return Effect.fail(
          stoppedForMemory(outcome, lean) ? new BuildMemoryExceeded() : new Error(outcome),
        );
      }).pipe(
        Effect.catch((error) =>
          Effect.succeed(error instanceof BuildMemoryExceeded ? "memory" : error.message),
        ),
      );
      const outOfMemory = first === "Worker exceeded memory limit.";
      expect(builds).toEqual(outOfMemory ? [false, true] : [false]);
      const stoppedAgain = [
        "Worker exceeded memory limit.",
        "Worker exceeded CPU time limit.",
      ].includes(second);
      expect(answer).toBe(outOfMemory ? (stoppedAgain ? "memory" : second) : first);
    }),
  ),
  "lean-runs-alone": property({ builds: Schema.Array(Build) }, ({ builds }) =>
    Effect.gen(function* () {
      const admitted = makeBuildAdmission(2, "50 seconds");
      const running = new Set<{ readonly lean: boolean }>();
      const shared: Array<ReadonlyArray<boolean>> = [];
      const run = (all: ReadonlyArray<typeof Build.Type>) =>
        Effect.forEach(
          all,
          (build) =>
            turns(build.startsAfter).pipe(
              Effect.andThen(
                admitted(
                  Effect.gen(function* () {
                    running.add(build);
                    if (running.size > 1) shared.push(Array.from(running, ({ lean }) => lean));
                    yield* turns(build.runsFor);
                    running.delete(build);
                  }),
                  build.lean,
                ),
              ),
            ),
          { concurrency: "unbounded" },
        );
      yield* run(builds);
      expect(shared.filter((leans) => leans.length > 2 || leans.includes(true))).toEqual([]);
      shared.length = 0;
      yield* run([0, 1].map(() => ({ lean: false, startsAfter: 0, runsFor: 4 })));
      expect(shared).toEqual([[false, false]]);
    }),
  ),
});
