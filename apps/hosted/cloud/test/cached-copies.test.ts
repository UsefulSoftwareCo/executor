import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { daysKept } from "../testing/cached-copies.ts";
import declarations from "./cached-copies.verifies.ts";

tests(declarations, {
  "app-copies-kept-thirty-days": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* daysKept).toEqual({
          "runtime-build-cache": 30,
          "runtime-framework-cache": 365,
          "build-cache": 30,
          "public page file": 30,
          "private page file": 30,
          icon: 30,
        });
      }),
    { runs: 1 },
  ),
});
