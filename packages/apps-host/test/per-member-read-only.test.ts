import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { agedKind } from "../testing/per-member-read-only.ts";
import declarations from "./per-member-read-only.verifies.ts";

tests(declarations, {
  "read-only-kind-kept-without-a-lifetime": property(
    {},
    () =>
      Effect.map(agedKind("none"), (answer) => {
        expect(answer.perMember).toBe(true);
        expect(answer.readOnly).toBe(true);
      }),
    { runs: 1 },
  ),
  "bounded-listing-loses-its-kind-when-stale": property(
    {},
    () =>
      Effect.map(agedKind("one minute"), (answer) => {
        expect(answer.perMember).toBe(true);
        expect(answer.readOnly).toBe(false);
      }),
    { runs: 1 },
  ),
});
