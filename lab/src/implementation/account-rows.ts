import { join } from "node:path";
import { pgliteLayer } from "../../../packages/fumadb-effect/src/implementation/pglite.ts";
import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const pointAccountToOnePassword = (directory: string, account: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`update executor_accounts
      set encrypted_credentials = ${Uint8Array.of(2, 1, ...new Uint8Array(120).fill(7))}
      where id = ${account}`,
  ).pipe(
    Effect.provide(pgliteLayer({ dataDir: join(directory, "executor.pglite") })),
    Effect.scoped,
    Effect.orDie,
  );
