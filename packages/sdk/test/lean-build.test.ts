import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { largeBuild } from "../testing/lean-build.ts";
import declarations from "./lean-build.verifies.ts";

tests(declarations, {
  "same-app-less-memory": property(
    {},
    () =>
      Effect.gen(function* () {
        const normal = yield* largeBuild(false);
        const lean = yield* largeBuild(true);
        expect(lean.bundle).toBe(normal.bundle);
        expect([normal.mapped, lean.mapped]).toEqual([true, false]);
        expect(lean.megabytes, `normal ${normal.megabytes} MB`).toBeLessThan(
          normal.megabytes * 0.85,
        );
      }),
    { runs: 1 },
  ),
});
