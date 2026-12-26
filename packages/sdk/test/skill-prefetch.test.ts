import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { checkLoaded } from "../testing/skill-prefetch-checks.ts";
import declarations from "./skill-prefetch.verifies.ts";

const apps = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 8 }));

tests(declarations, {
  "a-missing-check-refuses": property(
    { loaded: apps, answered: apps },
    ({ loaded, answered }) =>
      Effect.gen(function* () {
        const { passed, refused } = yield* checkLoaded({ loaded, answered });
        const all = Array.from({ length: loaded }, (_, index) => `app_${index}`);

        expect(passed).toEqual(all.slice(0, answered));
        expect(refused).toEqual(all.slice(answered));
      }),
    { runs: 20, regressions: { "one of eight has no answer": { loaded: 8, answered: 7 } } },
  ),
});
