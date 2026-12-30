import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { isTimeZone, settings } from "./config.ts";

export const zoneOf = (userId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{
      time_zone: string;
    }>`SELECT time_zone FROM time_zones WHERE user_id = ${userId}`;
    const fallback = yield* settings.DEFAULT_TIME_ZONE;
    return rows[0]?.time_zone ?? (isTimeZone(fallback) ? fallback : "UTC");
  });

export const setZone = (userId: string, zone: string) =>
  Effect.flatMap(
    Effect.service(SqlClient.SqlClient),
    (sql) => sql`INSERT INTO time_zones (user_id, time_zone, updated_at)
      VALUES (${userId}, ${zone}, ${Date.now()})
      ON CONFLICT (user_id) DO UPDATE SET time_zone = excluded.time_zone, updated_at = excluded.updated_at`,
  );
