import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { reportAfter, target } from "./failure-report-of.ts";
import declarations from "./failure-report.verifies.ts";

tests(declarations, {
  "an-error-that-does-not-return-is-reported": property(
    { failures: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 6 })) },
    ({ failures }) =>
      Effect.gen(function* () {
        const { report, lastError } = yield* reportAfter(failures);
        expect(report).toContain(`${target.id}: ${lastError}\n`);
        if (failures === 1) expect(report).toContain("It passed when run again on its own.");
      }),
    { runs: 30 },
  ),
});
