import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { startsAllowed } from "../testing/removed-organization-starts.ts";
import declarations from "./removed-organization-starts.verifies.ts";

tests(declarations, {
  "only-removed-ones-wait": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* startsAllowed).toEqual({
          named: { live: true, removed: false, removedWithoutApp: false },
          unnamed: { live: true, removed: false, unknown: true },
        });
      }),
    { runs: 1 },
  ),
});
