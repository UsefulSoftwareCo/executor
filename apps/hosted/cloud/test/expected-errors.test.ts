import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { expected, ours } from "../testing/failures.ts";
import { sentReports } from "../testing/sent-reports.ts";
import declarations from "./expected-errors.verifies.ts";

const failures = 500;

tests(declarations, {
  "one-in-a-hundred-expected-errors": property(
    {},
    () =>
      Effect.gen(function* () {
        for (const [name, fail] of Object.entries(ours)) {
          const reports = yield* sentReports(fail, 50);
          expect({ name, sent: reports.length }).toEqual({ name, sent: 50 });
          expect(reports.filter(({ tags }) => tags["sampled"] !== undefined)).toEqual([]);
        }
        for (const [name, fail] of Object.entries(expected)) {
          const reports = yield* sentReports(fail, failures);
          expect({ name, sent: reports.length }).toEqual({ name, sent: failures / 100 });
          expect(reports.every(({ tags }) => tags["sampled"] === "1 in 100")).toBe(true);
        }
      }),
    { runs: 1 },
  ),
});
