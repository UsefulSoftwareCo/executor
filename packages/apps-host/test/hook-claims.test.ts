import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { accountHookLimits, hookClaims } from "../testing/hook-claims.ts";
import declarations from "./hook-claims.verifies.ts";

const remainingMs = 6_000;
const cappedMs = remainingMs - accountHookLimits.resultReserveMs;

tests(declarations, {
  "hook-deadline-within-claim": property(
    {},
    () =>
      Effect.gen(function* () {
        const seen = yield* hookClaims({ remainingMs });
        const start = seen.calls.find((call) => call.call === "start");
        const result = seen.calls.find((call) => call.call === "result");
        expect(seen.calls.map((call) => call.call)).toEqual(["start", "result"]);
        expect(result?.claim).toBe(seen.claim);
        const deadline = Number(/did not answer within (\d+) ms/u.exec(result?.message ?? "")?.[1]);
        expect(deadline).toBeGreaterThanOrEqual(accountHookLimits.shortestHookMs);
        expect(deadline).toBeLessThanOrEqual(cappedMs);
        expect((result?.at ?? Infinity) - (start?.at ?? 0)).toBeLessThan(remainingMs);
        expect(seen.hooks).toHaveLength(1);
      }),
    { runs: 1 },
  ),
  "short-claim-released-without-hook": property(
    {},
    () =>
      Effect.gen(function* () {
        const seen = yield* hookClaims({
          remainingMs: accountHookLimits.resultReserveMs + accountHookLimits.shortestHookMs - 500,
        });
        expect(seen.calls.map((call) => [call.call, call.claim, call.released])).toEqual([
          ["start", undefined, undefined],
          ["release", seen.claim, true],
        ]);
        expect(seen.hooks).toEqual([]);
      }),
    { runs: 1 },
  ),
  "claim-released-when-restarted-before-the-hook": property(
    {},
    () =>
      Effect.gen(function* () {
        const seen = yield* hookClaims({
          remainingMs: undefined,
          restartDuringStart: true,
          releaseFailsFirst: true,
        });
        expect(
          seen.calls
            .filter((call) => call.call !== "start")
            .map((call) => [call.call, call.claim, call.released]),
        ).toEqual([
          ["release", seen.claim, false],
          ["release", seen.claim, true],
        ]);
        expect(seen.hooks).toEqual([]);
      }),
    { runs: 1 },
  ),
});
