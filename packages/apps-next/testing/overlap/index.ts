/**
 * A fixture: two scheduled jobs whose runs (7 s) outlast their interval (3 s),
 * one with Effect's defaults and one with `calculateNextRunFromPrevious`.
 * Each run records when it started and ended, so overlaps can be read back.
 */
import { Cron, DateTime, Effect, Layer } from "effect";
import { ClusterCron } from "effect/cluster";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";

const run = (job: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const slot = DateTime.formatIso(yield* ClusterCron.CurrentScheduledTime);
    const [row] = yield* sql<{ id: number }>`
      INSERT INTO cron_runs (job, slot, started) VALUES (${job}, ${slot}, ${Date.now()}) RETURNING id`;
    yield* Effect.sleep("7 seconds");
    yield* sql`UPDATE cron_runs SET ended = ${Date.now()} WHERE id = ${row!.id}`;
  }).pipe(Effect.orDie);

const every3 = Cron.parseUnsafe("*/3 * * * * *", "UTC");

export const app = Layer.mergeAll(
  ClusterCron.make({ name: "default", cron: every3, execute: run("default") }),
  ClusterCron.make({
    name: "serial",
    cron: every3,
    execute: run("serial"),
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
