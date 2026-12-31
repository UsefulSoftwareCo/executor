import { toolCallPrunePause } from "@executor-js/sdk/tool-call-log";
import { Effect, Fiber, Logger } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { pgliteLayer } from "../../../../packages/fumadb-effect/src/implementation/pglite.ts";
import { migrateToolCallLog } from "../src/implementation/tool-call-log-migration.ts";
import { keepToolCallLog, pruneToolCallLog } from "../src/implementation/tool-call-log.ts";

export const databaseLayer = pgliteLayer();

const count = (rows: ReadonlyArray<object>) =>
  Number((rows[0] as { readonly count?: unknown } | undefined)?.count);

export const agingLog = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table organization (id text primary key)`;
  yield* sql`create table "user" (id text primary key)`;
  yield* migrateToolCallLog;
  yield* sql`insert into organization values ('here')`;
  let stored = 0;
  const left = Effect.map(sql`select count(*)::int as count from hosted_tool_calls`, count);
  const requestsDuringPause = Effect.map(Effect.replicateEffect(left, 20), (answers) =>
    Number(answers.at(-1)),
  );
  return {
    storeFromLimit: (minutes: number, calls: number) =>
      Effect.gen(function* () {
        const first = stored;
        stored += calls;
        yield* sql`with added as (
            insert into hosted_tool_calls
              (id, organization_id, source, app_id, app_name, tool, status, started_at)
            select 'call_' || n, 'here', 'agent', 'app_one', 'Ledger', 'read', 'succeeded',
              now() - interval '30 days' + make_interval(mins => ${minutes}::integer)
            from generate_series(${first}::integer, ${stored - 1}::integer) n
            returning id)
          insert into hosted_tool_call_accounts (call_id, account_id, account_name, shared)
          select id, 'acc_one', 'Work', true from added`;
        return Array.from({ length: calls }, (_, index) => `call_${first + index}`);
      }),
    pruneInRealTime: TestClock.withLive(pruneToolCallLog),
    leftBeforeEachPauseEnds: (batches: number) =>
      Effect.gen(function* () {
        const pruning = yield* Effect.forkChild(pruneToolCallLog, { startImmediately: true });
        const seen = yield* Effect.forEach(Array.from({ length: batches }), () =>
          Effect.tap(requestsDuringPause, TestClock.adjust(toolCallPrunePause)),
        );
        yield* Fiber.join(pruning);
        return seen;
      }),
    kept: Effect.map(sql<{ id: string }>`select id from hosted_tool_calls`, (rows) =>
      rows.map((row) => row.id).toSorted(),
    ),
    accounts: Effect.map(sql`select count(*)::int as count from hosted_tool_call_accounts`, count),
    left,
    rowsRead: Effect.gen(function* () {
      yield* sql`select pg_stat_force_next_flush()`;
      return count(
        yield* sql`select (seq_tup_read + idx_tup_fetch)::int as count from pg_stat_user_tables
          where relname = 'hosted_tool_calls'`,
      );
    }),
  };
});

export const keptLog = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const log = yield* agingLog;
  const warnings: Array<unknown> = [];
  const logger = Logger.make(({ logLevel, message }) => {
    if (logLevel === "Warn") warnings.push(...[message].flat());
  });
  yield* sql`create function refuse_delete() returns trigger language plpgsql
    as $$ begin raise exception 'refused'; end $$`;
  yield* sql`create function refuse_analyze(tool text) returns text immutable language plpgsql
    as $$ begin raise exception 'refused'; end $$`;
  const state = Effect.map(
    sql<{
      calls: number;
      approval: string | null;
      counted: number;
      accountsCounted: boolean;
    }>`select
      (select count(*)::int from hosted_tool_calls where id <> 'overdue') as calls,
      (select status from hosted_tool_calls where id = 'overdue') as approval,
      (select reltuples::int from pg_class where relname = 'hosted_tool_calls') as counted,
      (select reltuples >= 0 from pg_class where relname = 'hosted_tool_call_accounts')
        as "accountsCounted"`,
    (rows) => rows[0]!,
  );
  return {
    storeFromLimit: log.storeFromLimit,
    warnings,
    refuseStatistics: sql`create statistics refused on (refuse_analyze(tool)) from hosted_tool_calls`,
    refuseDeletes: sql`create trigger refused before delete on hosted_tool_calls
      execute function refuse_delete()`,
    allowDeletes: sql`drop trigger refused on hosted_tool_calls`,
    storeOverdueApproval: sql`insert into hosted_tool_calls
      (id, organization_id, source, app_id, app_name, tool, status, started_at, approval_id,
        approval_expires_at)
      values ('overdue', 'here', 'agent', 'app_one', 'Ledger', 'write', 'awaiting-approval',
        now() - interval '1 hour', 'approval_one', now() - interval '1 minute')`,
    start: Effect.forkScoped(keepToolCallLog.pipe(Effect.provide(Logger.layer([logger])))),
    state,
    laterRound: Effect.andThen(TestClock.adjust("5 minutes"), state),
  };
});

export const settled = <A, E, R>(read: Effect.Effect<A, E, R>, done: (answer: A) => boolean) =>
  Effect.gen(function* () {
    let answer = yield* read;
    for (let tries = 0; tries < 200 && !done(answer); tries++) {
      yield* TestClock.withLive(Effect.sleep("10 millis"));
      answer = yield* read;
    }
    return answer;
  });
