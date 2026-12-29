import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { stoppedLists } from "../testing/native-registration.ts";
import declarations from "./native-registration.verifies.ts";

tests(declarations, {
  "a-stopped-list-registers-all-or-nothing": property(
    {},
    () =>
      Effect.gen(function* () {
        const { stopped, whole, nothing } = yield* stoppedLists;
        const steps = Array.from({ length: 100 }, (_, index) => index + 1);
        const left = yield* Effect.forEach(steps, stopped);
        for (const [index, had] of left.entries())
          expect([nothing, whole], `stopped after ${steps[index]} steps`).toContainEqual(had);
        expect(left).toContainEqual(nothing);
        expect(left).toContainEqual(whole);
      }),
    { runs: 1 },
  ),
});
