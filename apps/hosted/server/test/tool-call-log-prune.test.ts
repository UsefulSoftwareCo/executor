import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { toolCallPruneBatch } from "@executor-js/sdk/tool-call-log";
import { Effect, Schema } from "effect";
import { agingLog, databaseLayer } from "../testing/tool-call-log-prune.ts";
import declarations from "./tool-call-log-prune.verifies.ts";

const Moment = Schema.Struct({
  minutesFromLimit: Schema.Literals([-50_000, -60, -5, 5, 60, 40_000]),
  calls: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2 * toolCallPruneBatch + 1 })),
});

tests(declarations, {
  "deletes-only-expired-calls": property(
    { moments: Schema.Array(Moment).check(Schema.isBetweenLength(1, 6)) },
    ({ moments }) =>
      Effect.gen(function* () {
        const log = yield* agingLog;
        const kept: Array<string> = [];
        for (const { minutesFromLimit, calls } of moments) {
          const ids = yield* log.storeFromLimit(minutesFromLimit, calls);
          if (minutesFromLimit > 0) kept.push(...ids);
        }
        yield* log.pruneInRealTime;
        expect(yield* log.kept).toEqual(kept.toSorted());
        expect(yield* log.accounts).toBe(kept.length);
      }).pipe(Effect.provide(databaseLayer)),
    {
      runs: 3,
      regressions: {
        "several batches that started at one moment": {
          moments: [
            { minutesFromLimit: -5, calls: 2 * toolCallPruneBatch + 1 },
            { minutesFromLimit: 5, calls: toolCallPruneBatch },
          ],
        },
      },
    },
  ),
  "lets-requests-run": property(
    {},
    () =>
      Effect.gen(function* () {
        const log = yield* agingLog;
        const newer = 20_000;
        const batches = 10;
        const readsOfEachCall = ["picked", "deleted", "passed over once by the next batch"];
        yield* log.storeFromLimit(60, newer);

        const before = yield* log.rowsRead;
        yield* log.storeFromLimit(-60, batches * toolCallPruneBatch);
        yield* log.pruneInRealTime;
        expect((yield* log.rowsRead) - before, "rows read").toBeLessThanOrEqual(
          readsOfEachCall.length * (batches + 1) * toolCallPruneBatch,
        );

        yield* log.storeFromLimit(-60, batches * toolCallPruneBatch);
        expect(yield* log.leftBeforeEachPauseEnds(batches)).toEqual(
          Array.from(
            { length: batches },
            (_, batch) => newer + (batches - batch - 1) * toolCallPruneBatch,
          ),
        );
        expect(yield* log.left).toBe(newer);
      }).pipe(Effect.provide(databaseLayer)),
    { runs: 1 },
  ),
});
