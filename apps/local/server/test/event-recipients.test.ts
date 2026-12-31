import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { home, recipientsOf, work } from "../testing/event-recipients.ts";
import declarations from "./event-recipients.verifies.ts";

tests(declarations, {
  "events-reach-clients-by-account": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* recipientsOf([])).toEqual([
          "everything",
          "the app itself",
          "the app itself and work",
          "the whole app",
        ]);
        expect(yield* recipientsOf([work])).toEqual([
          "everything",
          "the app itself and work",
          "the whole app",
          "work",
          "work and home",
          "work, and home apart",
        ]);
        expect(yield* recipientsOf([work, home])).toEqual([
          "everything",
          "the whole app",
          "work and home",
        ]);
      }),
    { runs: 1 },
  ),
});
