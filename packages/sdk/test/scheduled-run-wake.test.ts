import { PgliteClient } from "@effect/sql-pglite";
import { expect } from "@effect/vitest";
import { makeControlledClock, property, tests } from "@executor-js/lab";
import { Clock, Effect, Layer, Schema } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { Statement } from "effect/sql";
import { pgliteLayer } from "fumadb-effect/pglite";
import { ScheduledRunId, ScheduleId } from "../src/contracts/schedules.ts";
import { AppId, OwnerId } from "../src/contracts/shared.ts";
import { database } from "../src/implementation/database.ts";
import { hostCrypto } from "../src/implementation/host-crypto.ts";
import { makeSchedules } from "../src/implementation/schedules.ts";
import { makeExecutorStorage } from "../src/implementation/storage.ts";
import declarations from "./scheduled-run-wake.verifies.ts";

const hour = 3_600_000;
const start = 1_000 * hour;
const schedule = ScheduleId.make("sch_one");

const unused = (): never => {
  throw new Error("Finding the next wake evaluates no app.");
};

const scheduler = Effect.gen(function* () {
  const storage = yield* makeExecutorStorage({ provider: "postgresql" });
  yield* storage.migrate;
  const { dispatcher } = makeSchedules(
    storage,
    { get: unused },
    {} as Parameters<typeof makeSchedules>[2],
    {} as Parameters<typeof makeSchedules>[3],
    yield* hostCrypto,
    undefined,
  );
  return { db: database(storage), dispatcher };
});

const services = Layer.mergeAll(pgliteLayer(), SecureRandom.layerWebCrypto, Digest.layerWebCrypto);

tests(declarations, {
  "ready-run-wakes-now": property(
    { expiresIn: Schema.NullOr(Schema.Literals([-hour, hour])) },
    ({ expiresIn }) =>
      Effect.gen(function* () {
        const clock = yield* makeControlledClock(start);
        const { db, dispatcher } = yield* scheduler;
        const createRun = (status: "awaiting-approval" | "ready", expiresAt: Date | null) =>
          db.create("scheduledRuns", {
            id: ScheduledRunId.make(`run_${status}`),
            scheduleId: schedule,
            app: AppId.make("app_one"),
            owner: OwnerId.make("owner"),
            name: "daily",
            status,
            scheduledAt: new Date(start),
            startedAt: new Date(start),
            finishedAt: null,
            requestId: null,
            expiresAt,
            failure: null,
            runner: "runner",
            revision: "saved",
            answer: null,
          });
        const wake = dispatcher.nextWake.pipe(
          Effect.map((date) => date?.getTime()),
          Effect.provideService(Clock.Clock, clock.clock),
        );
        yield* createRun("awaiting-approval", new Date(start + 2 * hour));
        expect(yield* wake).toBe(start + 2 * hour);
        yield* createRun("ready", expiresIn === null ? null : new Date(start + expiresIn));
        expect(yield* wake).toBe(start);
      }).pipe(Effect.provide(services)),
    {
      runs: 1,
      regressions: {
        "no expiry": { expiresIn: null },
        "a past expiry": { expiresIn: -hour },
        "a later expiry": { expiresIn: hour },
      },
    },
  ),
  "probes-read-the-index": property(
    { maxRunning: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 32 })) },
    ({ maxRunning }) =>
      Effect.gen(function* () {
        const { dispatcher } = yield* scheduler;
        const { pglite } = yield* PgliteClient.PgliteClient;
        yield* Effect.promise(() =>
          pglite.exec(`
            INSERT INTO executor_scheduled_runs
              (id, schedule_id, app, owner, name, status, scheduled_at, started_at, runner, revision)
            SELECT 'run_' || run, 'sch_one', 'app_one', 'owner', 'daily', 'succeeded', now(), now(), 'runner', 'saved'
            FROM generate_series(1, 3000) AS run;
            ANALYZE executor_scheduled_runs;
          `),
        );
        const sent: Array<string> = [];
        yield* dispatcher.nextWake.pipe(
          Effect.andThen(
            dispatcher.run({
              runner: "runner",
              authorize: () => Effect.void,
              maxRunning,
              work: { schedule },
            }),
          ),
          Effect.provideService(Statement.CurrentTransformer, (statement) =>
            Effect.sync(() => {
              sent.push(statement.compile()[0]);
              return statement;
            }),
          ),
        );
        const probes = sent.filter((text) => text.includes("executor_scheduled_runs"));
        expect(probes).toHaveLength(4);
        for (const probe of probes) {
          const plan = yield* Effect.promise(() => pglite.exec(`EXPLAIN (GENERIC_PLAN) ${probe}`));
          expect(JSON.stringify(plan)).toContain("executor_scheduled_runs_pending");
          expect(JSON.stringify(plan)).not.toContain("Seq Scan");
        }
      }).pipe(Effect.provide(services)),
    { runs: 2, regressions: { "one run at a time": { maxRunning: 1 } } },
  ),
});
