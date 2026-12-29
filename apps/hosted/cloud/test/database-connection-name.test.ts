import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Duration, Effect, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";
import type { DatabaseRoute } from "../src/infrastructure/database.ts";
import { invocationPool } from "../src/infrastructure/invocation-database.ts";
import { cloudObjectDatabase } from "../src/infrastructure/object-database.ts";
import { listening, recordingPostgres } from "../testing/recording-postgres.ts";
import declarations from "./database-connection-name.verifies.ts";

const route: DatabaseRoute = "hyperdrive";
const read = Effect.flatMap(SqlClient.SqlClient, (sql) => sql`select 1`);

tests(declarations, {
  "sessions-and-events-match": property(
    { sessions: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 5 })) },
    ({ sessions }) =>
      Effect.gen(function* () {
        const { startups, serve } = recordingPostgres();
        const port = yield* listening(serve);
        const url = Redacted.make(`postgres://user:password@127.0.0.1:${port}/db`);
        yield* read.pipe(Effect.provide(invocationPool(url, route)));
        const objectDatabase = yield* cloudObjectDatabase(
          Effect.succeed({ connectionString: Effect.succeed(url), route }),
        );
        const session = Effect.gen(function* () {
          const database = yield* objectDatabase(() => 0, Duration.zero);
          return yield* Effect.provide(read, yield* database.sql);
        });
        yield* Effect.replicateEffect(Effect.scoped(session), sessions);
        expect(startups).toHaveLength(1 + sessions);
        expect(startups[0]).toMatchObject({ application_name: "executor" });
        expect(startups).toEqual(startups.map(() => startups[0]));
      }).pipe(Effect.scoped),
    { runs: 5 },
  ),
});
