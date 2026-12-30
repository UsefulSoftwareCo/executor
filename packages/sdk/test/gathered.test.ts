import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { askTogether, limits, never } from "../testing/gathered-checks.ts";
import declarations from "./gathered.verifies.ts";

const at = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 120 }));
const Asked = Schema.Struct({
  at,
  cancelledAfter: Schema.Literals([never, never, never, 0, 20, 60]),
});
const took = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }));
const everyTry = limits.reduce((sum, limit) => sum + limit, 0);

tests(declarations, {
  "each-answer-is-its-own-and-fresh": property(
    { asked: Schema.Array(Asked).check(Schema.isBetweenLength(1, 12)), took },
    ({ asked, took }) =>
      Effect.gen(function* () {
        const { tries, mostRunning, answers } = yield* askTogether({
          asked,
          took,
          lost: () => undefined,
        });

        expect(mostRunning).toBeLessThanOrEqual(1);
        expect(tries.length).toBeLessThanOrEqual(asked.length);
        expect(answers).toHaveLength(asked.length);
        for (const [item, answer] of answers.entries()) {
          expect(answer).not.toBe("failed");
          if (answer === "failed") continue;
          if (answer === "cancelled") expect(asked[item]?.cancelledAfter).not.toBe(never);
          else {
            expect(answer.item).toBe(item);
            expect(answer.began).toBeGreaterThanOrEqual(answer.asked);
          }
        }
      }),
    {
      runs: 60,
      regressions: {
        "the check that runs a shared round is cancelled": {
          asked: [
            { at: 0, cancelledAfter: never },
            { at: 1, cancelledAfter: 60 },
            { at: 2, cancelledAfter: never },
          ],
          took: 40,
        },
      },
    },
  ),
  "a-lost-round-is-tried-again-then-asked-alone": property(
    {
      asked: Schema.Array(at).check(Schema.isBetweenLength(2, 12)),
      took,
      first: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3 })),
      lasts: Schema.Boolean,
      how: Schema.Literals(["fails", "hangs"]),
    },
    ({ asked, took, first, lasts, how }) =>
      Effect.gen(function* () {
        const { tries, answers } = yield* askTogether({
          asked: asked.map((at) => ({ at, cancelledAfter: never })),
          took,
          lost: (tried, items) =>
            tried === first || (lasts && tried > first && items > 1) ? how : undefined,
        });

        for (const [item, answer] of answers.entries()) {
          expect(answer).toMatchObject({ item });
          if (typeof answer === "string") continue;
          expect(answer.began).toBeGreaterThanOrEqual(answer.asked);
          expect(answer.answered - answer.asked).toBeLessThanOrEqual(2 * (everyTry + took) + 5);
        }
        expect(tries.length).toBeLessThanOrEqual(asked.length + 1 + limits.length);
      }),
    {
      runs: 60,
      regressions: {
        "every shared round hangs": {
          asked: [0, 1, 2, 3, 100],
          took: 40,
          first: 2,
          lasts: true,
          how: "hangs",
        },
        "one shared round fails": {
          asked: [0, 1, 2, 3],
          took: 40,
          first: 2,
          lasts: false,
          how: "fails",
        },
      },
    },
  ),
});
