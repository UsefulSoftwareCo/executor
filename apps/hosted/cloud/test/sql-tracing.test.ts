import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { pgliteLayer } from "fumadb-effect/pglite";
import { PlanReuse, sqlTracing } from "../src/implementation/sql-tracing.ts";
import declarations from "./sql-tracing.verifies.ts";

const sent = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{ readonly text: string }>`select current_query() as text`;
}).pipe(
  Effect.map(([row]) => row?.text),
  Effect.withSpan("request"),
);

tests(declarations, {
  "same-text-reuses-its-plan": property(
    { requests: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 5 })) },
    ({ requests }) =>
      Effect.gen(function* () {
        const texts = (reuses: boolean) =>
          Effect.forEach(Array.from({ length: requests }), () => sent).pipe(
            Effect.provide(sqlTracing),
            Effect.provideService(PlanReuse, reuses),
          );
        expect(new Set(yield* texts(true))).toEqual(new Set(["select current_query() as text"]));
        expect(new Set(yield* texts(false)).size).toBe(requests);
      }).pipe(Effect.provide(pgliteLayer())),
    { runs: 3 },
  ),
});
