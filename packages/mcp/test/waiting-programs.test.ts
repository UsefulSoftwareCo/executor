import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { programsWaiting } from "../testing/waiting-programs.ts";
import declarations from "./waiting-programs.verifies.ts";

tests(declarations, {
  "pay-only-for-apps-they-use": property(
    {},
    () =>
      Effect.gen(function* () {
        const { each, answers, listed } = yield* programsWaiting(50, 138);
        expect(answers.length).toBe(50);
        const appsAndSearch = 138 + 1;
        for (const answer of answers) expect(answer).toContain(`sum 3 of ${appsAndSearch}`);
        expect(listed).toEqual([["app_1", 50]]);
        expect(each).toBeLessThan(450_000);
      }),
    { runs: 1 },
  ),
});
