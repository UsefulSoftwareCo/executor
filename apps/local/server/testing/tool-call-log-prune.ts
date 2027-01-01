import { emptyDatabase } from "@executor-js/lab";
import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { localToolCallLog, migrateToolCallLog } from "../src/implementation/tool-call-log.ts";

export const databaseLayer = emptyDatabase();

export const agingLog = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* migrateToolCallLog;
  const store = (kind: "old" | "new", minutesFromLimit: number, calls: number) =>
    sql`with added as (
        insert into local_tool_calls (id, source, app_id, app_name, status, started_at)
        select ${kind} || '_' || n, 'agent', 'app_one', 'Ledger', 'succeeded',
          now() - interval '30 days' + make_interval(mins => ${minutesFromLimit}::integer)
        from generate_series(1, ${calls}::integer) n
        returning id)
      insert into local_tool_call_accounts (call_id, account_id, account_name)
      select id, 'acc_one', 'Work' from added`;
  return {
    store,
    prune: TestClock.withLive(
      localToolCallLog(sql, () => Effect.succeed(undefined), yield* Effect.scope).prune,
    ),
    left: sql`select split_part(c.id, '_', 1) as kind, count(*)::int as calls,
        count(a.call_id)::int as accounts
      from local_tool_calls c full join local_tool_call_accounts a on a.call_id = c.id
      group by 1`,
  };
});
