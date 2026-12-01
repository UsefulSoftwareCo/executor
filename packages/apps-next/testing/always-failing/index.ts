/**
 * A fixture: a scheduled job, every minute, whose body always fails. Plain
 * Effect left running retries it on its entity restart policy; on Executor the
 * app goes idle between attempts and must not make more of them.
 */
import { Cron, Effect, Layer } from "effect";
import { ClusterCron } from "effect/cluster";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";

const attempt = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO attempts (slot, outcome, at) VALUES ('any', 'failed', ${Date.now()})`;
  return yield* Effect.fail(new Error("always fails"));
}).pipe(Effect.orDie);

export const app = Layer.mergeAll(
  ClusterCron.make({
    name: "always-failing",
    cron: Cron.parseUnsafe("0 * * * * *", "UTC"),
    execute: attempt,
    calculateNextRunFromPrevious: true,
  }),
  HttpRouter.add(
    "GET",
    "/attempts",
    Effect.flatMap(
      Effect.service(SqlClient.SqlClient),
      (sql) => sql`SELECT at FROM attempts ORDER BY id`,
    ).pipe(
      Effect.map((rows) => HttpServerResponse.jsonUnsafe(rows)),
      Effect.orDie,
    ),
  ),
);
