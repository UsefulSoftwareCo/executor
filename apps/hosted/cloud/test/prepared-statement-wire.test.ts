import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { PlanReuse } from "../src/implementation/sql-tracing.ts";
import { cloudDatabasePool } from "../src/infrastructure/database.ts";
import { listening, recordingPostgres } from "../testing/recording-postgres.ts";
import declarations from "./prepared-statement-wire.verifies.ts";

const limit = 65_536;

tests(declarations, {
  "pooler-safe-messages": property(
    {
      sizes: Schema.Array(Schema.Literals([10, limit, limit + 1, 200_000, 3_000_000])).check(
        Schema.isBetweenLength(1, 6),
      ),
      grouped: Schema.Boolean,
    },
    ({ sizes, grouped }) =>
      Effect.gen(function* () {
        const { bound, types, serve } = recordingPostgres();
        const port = yield* listening(serve);
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          for (const size of sizes) {
            yield* sql`insert into saved values (${new Uint8Array(size)})`;
            yield* sql`select ${"small"}::text from no_such_table`.pipe(Effect.ignore);
          }
        }).pipe(
          Effect.provide(
            cloudDatabasePool({
              url: Redacted.make(`postgres://user:password@127.0.0.1:${port}/db`),
              route: "hyperdrive",
              maxConnections: 1,
              statementGroups: grouped,
            }),
          ),
          Effect.provideService(PlanReuse, true),
        );
        expect(bound.map(({ named, bytes }) => ({ named, large: bytes > limit + 200 }))).toEqual(
          sizes.map((size) => ({ named: size <= limit, large: size > limit + 200 })),
        );
        expect(types.has("C")).toBe(false);
      }).pipe(Effect.scoped),
    {
      runs: 10,
      regressions: { "a large approval": { sizes: [10, 3_000_000, 10], grouped: true } },
    },
  ),
});
