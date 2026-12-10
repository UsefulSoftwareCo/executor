/**
 * A fixture: two scheduled jobs every 2 s. With Effect's defaults, each run (2.5 s) outlasts the
 * interval, so its next slot is not the one after "now" when a runner starts: a `wake()` start-up
 * that scheduled the job again beside its stored run would start a second chain, and two runs of
 * the job at once. With `calculateNextRunFromPrevious`, each run takes 1.5 s. Each run records
 * when it started and ended.
 */
import { Cron, DateTime, Effect, Layer } from "effect";
import { ClusterCron } from "effect/cluster";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";

const run = (job: string, ms: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const slot = DateTime.formatIso(yield* ClusterCron.CurrentScheduledTime);
    const [row] = yield* sql<{ id: number }>`
      INSERT INTO cron_runs (job, slot, started) VALUES (${job}, ${slot}, ${Date.now()}) RETURNING id`;
    yield* Effect.sleep(`${ms} millis`);
    yield* sql`UPDATE cron_runs SET ended = ${Date.now()} WHERE id = ${row!.id}`;
  }).pipe(Effect.orDie);

const every2 = Cron.parseUnsafe("*/2 * * * * *", "UTC");

export const app = Layer.mergeAll(
  ClusterCron.make({ name: "default", cron: every2, execute: run("default", 2_500) }),
  ClusterCron.make({
    name: "serial",
    cron: every2,
    execute: run("serial", 1_500),
    calculateNextRunFromPrevious: true,
  }),
  HttpRouter.add(
    "GET",
    "/runs",
    Effect.flatMap(
      Effect.service(SqlClient.SqlClient),
      (sql) => sql`SELECT job, slot, started, ended FROM cron_runs ORDER BY id`,
    ).pipe(
      Effect.map((rows) => HttpServerResponse.jsonUnsafe(rows)),
      Effect.orDie,
    ),
  ),
);
