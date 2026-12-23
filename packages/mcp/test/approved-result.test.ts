import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  approvedResultInProgram,
  automaticallyApprovedResult,
} from "../testing/approved-result.ts";
import declarations from "./approved-result.verifies.ts";

const million = 1_000_000;
const limits = {
  singleBytes: 4 * million,
  memoryBytes: 12 * million,
  copiesWhileAnswering: 2,
};

tests(declarations, {
  "bounded-like-any-other": property(
    { megabytes: Schema.Literals([1.5, 3.9, 4.1, 6]) },
    ({ megabytes }) =>
      Effect.gen(function* () {
        const answer = yield* automaticallyApprovedResult("x".repeat(megabytes * million), limits);
        expect(answer.includes("ToolResultTooLarge")).toBe(megabytes > 4);
        for (const approval of ["automatic", "model"] as const) {
          const value = "x".repeat(megabytes * million);
          const seen = yield* approvedResultInProgram(value, approval);
          expect(seen.answer).toContain(String(value.length));
          expect(seen).toMatchObject({ calls: 1, left: 0, calling: 0 });
          expect(seen.held).toBeGreaterThanOrEqual(value.length);
        }
      }),
    { runs: 8 },
  ),
});
