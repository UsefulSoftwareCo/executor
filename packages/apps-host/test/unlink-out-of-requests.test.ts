import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { unlinkOutOfRequests } from "../testing/unlink-out-of-requests.ts";
import declarations from "./unlink-out-of-requests.verifies.ts";

tests(declarations, {
  "unlink-out-of-requests-is-delivered-again": property(
    {},
    () =>
      Effect.gen(function* () {
        const seen = yield* unlinkOutOfRequests;
        expect(seen.first).toEqual({
          deliver: true,
          claim: expect.any(String),
          remainingMs: expect.any(Number),
        });
        expect(seen.refusedNext).toBe(true);
        expect(seen.afterRefusal).toEqual({
          state: "pending",
          attempts: 1,
          delivering: false,
          later: true,
          link: ["unlinking"],
        });
        expect(seen.dueAtOnce).toBe(false);
        expect(seen.dueLater).toBe(true);
        expect(seen.second).toEqual({
          deliver: true,
          claim: expect.any(String),
          remainingMs: expect.any(Number),
        });
        expect(seen.afterDelivery).toEqual({
          state: "delivered",
          attempts: 2,
          delivering: true,
          later: false,
          link: [],
        });
        expect(seen.withheldAfterRefusal).toEqual({
          state: "pending",
          withheldNoted: true,
        });
        expect(seen.withheldAfterDelivery).toEqual({
          state: "failed",
          withheldNoted: true,
        });
      }),
    { runs: 1 },
  ),
  "unlink-out-of-requests-gives-up-after-its-retries": property(
    {},
    () =>
      Effect.gen(function* () {
        const seen = yield* unlinkOutOfRequests;
        expect(
          seen.rounds.map((round) => [
            round.dueBefore,
            round.state,
            round.attempts,
            round.dueEarly,
          ]),
        ).toEqual([
          [true, "pending", 1, false],
          [true, "pending", 2, false],
          [true, "pending", 3, false],
          [true, "failed", 4, false],
        ]);
        expect(seen.rounds.map((round) => round.link)).toEqual([
          ["unlinking"],
          ["unlinking"],
          ["unlinking"],
          [],
        ]);
        expect(seen.gaveUpWith).toContain("Executor ran it 4 times and gives up");
      }),
    { runs: 1 },
  ),
});
