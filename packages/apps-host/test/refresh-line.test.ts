import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { refreshLineLimits } from "../src/node/refresh-line.ts";
import { refreshStarts } from "../testing/refresh-line.ts";
import declarations from "./refresh-line.verifies.ts";

const { atOnce, turnMs } = refreshLineLimits;
const Refresh = Schema.Literals([1, 100, turnMs - 1, turnMs, 2 * turnMs, "never"]);

const expectedStarts = (refreshes: ReadonlyArray<typeof Refresh.Type>) => {
  const free = Array.from({ length: atOnce }, () => 0);
  return refreshes.map((refresh) => {
    const at = Math.min(...free);
    free[free.indexOf(at)] = at + (refresh === "never" ? turnMs : Math.min(refresh, turnMs));
    return at;
  });
};

tests(declarations, {
  "every-list-gets-a-turn": property(
    { refreshes: Schema.Array(Refresh).check(Schema.isMaxLength(60)) },
    ({ refreshes }) =>
      Effect.gen(function* () {
        expect(yield* refreshStarts(refreshes)).toEqual(
          expectedStarts(refreshes).map((at, index) => [index, at]),
        );
      }),
    {
      runs: 50,
      regressions: {
        "four apps that never answer, and one behind them": {
          refreshes: ["never", "never", "never", "never", 100],
        },
        "a search that finds sixty old lists": {
          refreshes: Array.from({ length: 60 }, () => 100 as const),
        },
      },
    },
  ),
});
