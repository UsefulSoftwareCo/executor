import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { backlogged } from "../testing/upkept-database.ts";
import declarations from "./database-upkeep.verifies.ts";

const Rows = Schema.Int.check(Schema.isBetween({ minimum: 45_000, maximum: 50_000 }));

tests(declarations, {
  "the-database-stops-growing": property(
    { rows: Rows },
    ({ rows }) =>
      Effect.gen(function* () {
        const { clock, sql } = yield* backlogged(rows);
        const size = sql<{ readonly table: number; readonly index: number }>`select
          pg_relation_size('backlog')::int as table,
          pg_relation_size('backlog_body')::int as index`;
        const [before] = yield* size;
        yield* clock.advance("10 minutes");
        yield* sql`insert into backlog
          select i, repeat(md5(i::text), 25)
          from generate_series(100001, 100000 + ${Math.floor(rows / 2)}::int) i`;
        const [after] = yield* size;
        expect(after?.table).toBe(before?.table);
        expect(after?.index).toBeLessThan(before?.index ?? 0);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "a-mark-is-stored-first": property(
    { rows: Schema.Int.check(Schema.isBetween({ minimum: 500, maximum: 1_500 })) },
    ({ rows }) =>
      Effect.gen(function* () {
        const { clock, confirmed, markedIn } = yield* backlogged(rows);
        yield* clock.advance("5 minutes");
        expect(confirmed).toEqual([{ copy: expect.any(String), vacuums: 0 }]);
        for (const { copy } of confirmed) expect(yield* markedIn(copy)).toHaveLength(1);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "a-crash-loses-nothing": property(
    { rows: Rows },
    ({ rows }) =>
      Effect.gen(function* () {
        const { storage, clock, contentsOf } = yield* backlogged(rows);
        const kept = { rows: Math.floor(rows / 5), sound: true };
        const copies = yield* storage.copiesAfterWritesOf(300, clock.advance("10 minutes"));
        expect(copies.length, "large writes").toBeGreaterThan(2);
        for (const copy of copies) expect(yield* contentsOf(copy), copy).toEqual(kept);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
});
