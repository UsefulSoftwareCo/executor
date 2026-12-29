import { Effect, Schema } from "effect";
import type { SqlClient, Statement } from "effect/sql";

export const toolCallPruneBatch = 200;
export const toolCallPrunePause = "20 millis";

const PrunedBatch = Schema.Tuple([
  Schema.Struct({ count: Schema.Number, reached: Schema.NullOr(Schema.String) }),
]);

// external: PGlite runs each statement on the server's only thread and never collects planner
// statistics, so batches stay small and pause for other requests. The oldest calls are picked before
// the cutoff applies: with both bounds in one scan it expects few matches and sorts every old call.
export const pruneToolCalls = (
  sql: SqlClient.SqlClient,
  options: {
    readonly table: string;
    readonly cutoff: Statement.Fragment;
    readonly maxRows?: number;
  },
) =>
  Effect.gen(function* () {
    const calls = sql(options.table);
    const maxRows = options.maxRows ?? Infinity;
    let from = "-infinity";
    let previous = from;
    for (let pruned = 0; pruned < maxRows;) {
      const rows = yield* sql`with gone as (
          delete from ${calls} where id = any(array(
            select id from (
              select id, started_at from ${calls} where started_at >= ${from}::timestamptz
              order by started_at limit ${toolCallPruneBatch}) oldest
            where started_at < ${options.cutoff}))
          returning started_at)
        select count(*)::int as count, max(started_at)::text as reached from gone`;
      const [{ count, reached }] = yield* Schema.decodeUnknownEffect(PrunedBatch)(rows);
      if (count < toolCallPruneBatch || reached === null) return;
      pruned += count;
      // external: Postgres skips deleted index entries cheaply only once a later scan has read them.
      from = previous;
      previous = reached;
      yield* Effect.sleep(toolCallPrunePause);
    }
  });
