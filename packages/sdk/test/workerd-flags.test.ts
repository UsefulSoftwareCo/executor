import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Exit, Schema } from "effect";
import { startedWorkerd } from "../testing/workerd-flags.ts";
import declarations from "./workerd-flags.verifies.ts";

tests(declarations, {
  "optimizes-one-function-at-a-time": property(
    { given: Schema.Array(Schema.Literals([2, 8])).check(Schema.isMaxLength(1)) },
    ({ given }) =>
      Effect.gen(function* () {
        const started = yield* startedWorkerd({
          given: given.map((tasks) => `--wasm-num-compilation-tasks=${tasks}`),
        });
        expect(started.warnings).toEqual([]);
        expect([...started.flags]).toEqual(
          expect.arrayContaining([
            "--expose-gc",
            "--no-flush-liftoff-code",
            "--wasm-tier-up",
            `--wasm-num-compilation-tasks=${given[0] ?? 1}`,
          ]),
        );
      }),
    { runs: 6 },
  ),
  "starts-without-a-refused-flag": property(
    {},
    () =>
      Effect.gen(function* () {
        const started = yield* startedWorkerd({ unknown: ["--not-in-this-v8"] }).pipe(Effect.exit);
        expect(Exit.isSuccess(started), String(started)).toBe(true);
        if (Exit.isFailure(started)) return;
        expect(started.value.served).toBe("served");
        expect(started.value.warnings).toHaveLength(1);
        expect([...started.value.flags]).toContain("--wasm-num-compilation-tasks=128");
      }),
    { runs: 1 },
  ),
});
