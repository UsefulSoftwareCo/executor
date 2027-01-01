import { Effect } from "effect";
import type { SqlClient } from "effect/sql";

export const removedRecords = (sql: SqlClient.SqlClient, app: string) =>
  sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`delete from apps_host_active where app = ${app}`;
      yield* sql`delete from apps_host_deployments where app = ${app}`;
      return true;
    }),
  );
