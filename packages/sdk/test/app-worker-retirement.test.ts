import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { runRetirement } from "../testing/retirement-workerd.ts";
import declarations from "./app-worker-retirement.verifies.ts";

tests(declarations, {
  "idle-unload": property(
    {},
    () =>
      Effect.gen(function* () {
        const log = yield* Effect.promise(runRetirement);
        expect(log).toContain("[ PASS ] host");
        expect(log).not.toMatch(
          /error:|uncaught exception|script terminated for unknown reasons/iu,
        );
      }),
    { runs: 1 },
  ),
});
