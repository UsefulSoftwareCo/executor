import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { exercise } from "../testing/helper-lifetime.ts";
import declarations from "./helper-lifetime.verifies.ts";

const scenario = (phase: Parameters<typeof exercise>[0]) =>
  property(
    {},
    () =>
      Effect.gen(function* () {
        const result = yield* Effect.promise(() => exercise(phase, false));
        expect(result).toEqual({ remaining: 0, isolated: true });
      }),
    { runs: 1 },
  );

tests(declarations, {
  idle: scenario("idle"),
  busy: scenario("busy"),
  starting: scenario("starting"),
  collector: scenario("collector"),
  takeover: scenario("takeover"),
  isolation: scenario("isolation"),
  strangers: scenario("strangers"),
  "reused-pid": scenario("reused-pid"),
});
