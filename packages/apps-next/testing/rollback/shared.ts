import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";

export const record = (kind: string, detail: string) =>
  Effect.flatMap(Effect.service(SqlClient.SqlClient), (sql) =>
    sql`INSERT INTO runs (kind, detail, at) VALUES (${kind}, ${detail}, ${Date.now()})`.pipe(
      Effect.asVoid,
    ),
  );

export const Runs = HttpRouter.add(
  "GET",
  "/runs",
  Effect.flatMap(
    Effect.service(SqlClient.SqlClient),
    (sql) => sql`SELECT kind, detail, at FROM runs ORDER BY id`,
  ).pipe(
    Effect.map((rows) => HttpServerResponse.jsonUnsafe(rows)),
    Effect.orDie,
  ),
);
