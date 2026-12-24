import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { idleSubscription } from "../testing/idle-subscription.ts";
import declarations from "./idle-subscription.verifies.ts";

tests(declarations, {
  "rests-when-the-gateway-speaks": property(
    {},
    () =>
      Effect.gen(function* () {
        const quiet = yield* idleSubscription(false, [9, 2]);
        expect(quiet.first).toContain("subscriptions/acknowledged");
        expect(quiet).toMatchObject({ pieces: [0, 1], stillOpen: true });
        for (const spoken of [undefined, true]) {
          const { pieces, stillOpen } = yield* idleSubscription(spoken, [9]);
          expect(stillOpen).toBe(true);
          expect(pieces[0]).toBeGreaterThanOrEqual((9 * 60) / 5 - 1);
          expect(pieces[0]).toBeLessThanOrEqual((9 * 60) / 5 + 1);
        }
      }),
    { runs: 1 },
  ),
});
