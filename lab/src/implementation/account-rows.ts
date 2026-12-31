import { join } from "node:path";
import { pgliteLayer } from "fumadb-effect/pglite";
import { Effect } from "effect";
import { SqlClient } from "effect/sql";

const changed = (
  directory: string,
  change: (sql: SqlClient.SqlClient) => Effect.Effect<unknown, unknown>,
) =>
  Effect.flatMap(SqlClient.SqlClient, change).pipe(
    Effect.provide(pgliteLayer({ dataDir: join(directory, "executor.pglite") })),
    Effect.scoped,
    Effect.orDie,
  );

export const failLookups = (directory: string, account: string) =>
  changed(
    directory,
    (sql) => sql`update executor_accounts set allowed_hosts = '5' where id = ${account}`,
  );

export const mendLookups = (directory: string, account: string) =>
  changed(
    directory,
    (sql) => sql`update executor_accounts set allowed_hosts = null where id = ${account}`,
  );

export const spoilCredentials = (directory: string, account: string) =>
  changed(
    directory,
    (sql) =>
      sql`update executor_accounts set encrypted_credentials = ${new Uint8Array(64).fill(2)}
        where id = ${account}`,
  );
