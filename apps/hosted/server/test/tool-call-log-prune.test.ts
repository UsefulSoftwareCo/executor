import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { toolCallPruneBatch } from "@executor-js/sdk/tool-call-log";
import { Effect, Schema } from "effect";
import { agingLog, databaseLayer, keptLog, settled } from "../testing/tool-call-log-prune.ts";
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
  "clears-while-statistics-fail": property(
    {},
    () =>
      Effect.gen(function* () {
        const log = yield* keptLog;
        yield* log.storeFromLimit(-60, 200);
        yield* log.storeOverdueApproval;
        yield* log.refuseStatistics;
        yield* log.start;
        const cleared = { calls: 0, approval: "expired", counted: -1, accountsCounted: true };
        expect(
          yield* settled(log.state, ({ calls, accountsCounted }) => calls === 0 && accountsCounted),
          "after one round",
        ).toEqual(cleared);

        yield* log.storeFromLimit(-60, 10);
        expect(
          yield* settled(log.laterRound, ({ calls }) => calls === 0),
          "after a later round",
        ).toEqual(cleared);
        expect(log.warnings).toContain("Tool call statistics refresh failed");
        expect(log.warnings).not.toContain("Tool call log pruning failed");
      }).pipe(Effect.scoped, Effect.provide(databaseLayer)),
    { runs: 1 },
  ),
  "counts-while-clearing-fails": property(
    {},
    () =>
      Effect.gen(function* () {
        const log = yield* keptLog;
        yield* log.storeFromLimit(-60, 100);
        yield* log.refuseDeletes;
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* log.start;
            expect(
              yield* settled(log.state, ({ counted }) => counted === 100),
              "after one round",
            ).toMatchObject({ calls: 100, counted: 100 });

            yield* log.storeFromLimit(-60, 100);
            expect(
              yield* settled(log.laterRound, ({ counted }) => counted === 200),
              "after a later round",
            ).toMatchObject({ calls: 200, counted: 200 });
            expect(log.warnings).toContain("Tool call log pruning failed");
            expect(log.warnings).not.toContain("Tool call statistics refresh failed");

            yield* log.storeOverdueApproval;
            yield* log.allowDeletes;
            expect(
              yield* settled(log.laterRound, ({ calls, counted }) => calls === 0 && counted < 200),
              "once deletes work again",
            ).toMatchObject({ calls: 0, approval: "expired" });
          }),
        );

        const { counted } = yield* log.state;
        yield* log.storeFromLimit(-60, 300);
        expect(
          yield* settled(log.laterRound, (left) => left.calls < 300 || left.counted !== counted),
          "after the server stopped",
        ).toMatchObject({ calls: 300, counted });
      }).pipe(Effect.provide(databaseLayer)),
    { runs: 1 },
  ),
});
