import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { backgroundRefreshes } from "../testing/background-refreshes-workerd.ts";
import declarations from "./background-refreshes.verifies.ts";

tests(declarations, {
  "a-call-waits-only-for-its-own-refreshes": property(
    {},
    () =>
      Effect.gen(function* () {
        const { apart } = yield* Effect.promise(backgroundRefreshes);
        expect(apart).toEqual({
          besideEnded: true,
          ownEndedEarly: false,
          ownEnded: true,
          ownRefreshed: "second",
        });
      }),
    { runs: 1 },
  ),
  "every-refresh-that-ends-is-settled": property(
    {},
    () =>
      Effect.gen(function* () {
        const { settled } = yield* Effect.promise(backgroundRefreshes);
        expect(settled).toEqual({
          failed: true,
          interrupted: true,
          severalEndedEarly: false,
          severalEnded: true,
          severalRefreshed: "second",
        });
      }),
    { runs: 1 },
  ),
  "a-refresh-cut-off-leaves-nothing-behind": property(
    {},
    () =>
      Effect.gen(function* () {
        const { cutOff } = yield* Effect.promise(backgroundRefreshes);
        expect(cutOff).toEqual({ cutEnded: true, nextEnded: true });
      }),
    { runs: 1 },
  ),
});
