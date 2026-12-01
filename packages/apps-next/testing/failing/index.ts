/**
 * A fixture: a scheduled job whose body fails its first three attempts at each
 * slot, then succeeds. Effect delivers a failed run again with a backoff, so
 * the app has due work between attempts. Every attempt is recorded.
 */
import { Cron, DateTime, Effect, Layer } from "effect";
import { ClusterCron } from "effect/cluster";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";

const attempt = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const slot = DateTime.formatIso(yield* ClusterCron.CurrentScheduledTime);
  const [row] = yield* sql<{ n: number }>`SELECT count(*) AS n FROM attempts WHERE slot = ${slot}`;
  const failing = row!.n < 3;
  yield* sql`INSERT INTO attempts (slot, outcome, at) VALUES (${slot}, ${failing ? "failed" : "succeeded"}, ${Date.now()})`;
  if (failing) return yield* Effect.fail(new Error(`attempt ${row!.n + 1} at ${slot} fails`));
}).pipe(Effect.orDie);

export const app = Layer.mergeAll(
  ClusterCron.make({
    name: "flaky",
    cron: Cron.parseUnsafe("0,30 * * * * *", "UTC"),
    execute: attempt,
    calculateNextRunFromPrevious: true,
  }),
  HttpRouter.add(
    "GET",
    "/attempts",
    Effect.flatMap(
      Effect.service(SqlClient.SqlClient),
      (sql) => sql`SELECT slot, outcome, at FROM attempts ORDER BY id`,
    ).pipe(
      Effect.map((rows) => HttpServerResponse.jsonUnsafe(rows)),
      Effect.orDie,
    ),
  ),
);
