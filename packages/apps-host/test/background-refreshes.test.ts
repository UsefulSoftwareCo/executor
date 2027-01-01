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
  "listings-at-once-refresh-once": property(
    {},
    () =>
      Effect.gen(function* () {
        const { atOnce } = yield* Effect.promise(backgroundRefreshes);
        const once = {
          listed: ["first", "first", "first", "first", "first"],
          refreshes: 1,
          endedEarly: 4,
          logs: [],
          refreshed: "second",
        };
        expect(atOnce).toEqual({ plain: once, prefixed: once });
      }),
    { runs: 1 },
  ),
  "a-refresh-runs-apart-from-transactions": property(
    {},
    () =>
      Effect.gen(function* () {
        const { transactions } = yield* Effect.promise(backgroundRefreshes);
        const apart = { listed: "first", began: true, refreshes: 1, refreshed: "second" };
        const held = { ...apart, beganWhileOpen: false };
        expect(transactions).toEqual({
          committed: apart,
          rolledBack: apart,
          heldThenCommitted: held,
          heldThenRolledBack: held,
        });
      }),
    { runs: 1 },
  ),
  "a-refresh-is-noted-before-it-runs": property(
    {},
    () =>
      Effect.gen(function* () {
        const { noted } = yield* Effect.promise(backgroundRefreshes);
        expect(noted).toMatchObject({ stopped: true, listed: "first", refreshes: 1, otherCopy: 1 });
      }),
    { runs: 1 },
  ),
  "a-deploy-is-followed-by-a-fresh-refresh": property(
    {},
    () =>
      Effect.gen(function* () {
        const { noted } = yield* Effect.promise(backgroundRefreshes);
        expect(noted).toMatchObject({ otherBuild: 1, otherBuildAgain: 1 });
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
