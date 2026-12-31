import type { ToolKind } from "@executor-js/sdk/core";
import { ToolCallId } from "@executor-js/sdk/tool-call-log";
import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { pgliteLayer } from "../../../../packages/fumadb-effect/src/implementation/pglite.ts";
import { toolCallSteps, toolCallWalk } from "../src/contracts/tool-call-log.ts";
import {
  type CallFilters,
  type CallMatch,
  callMatching,
} from "../src/implementation/tool-call-log-matching.ts";
import { migrateToolCallLog } from "../src/implementation/tool-call-log-migration.ts";
import {
  countInSteps,
  findCalls,
  type FoundCalls,
  type WalkLimits,
} from "../src/implementation/tool-call-log-walk.ts";

export interface StoredCall {
  readonly organization: string;
  readonly user: string | null;
  readonly userName: string;
  readonly app: string;
  readonly appName: string;
  readonly tool: string | null;
  readonly kind: ToolKind | null;
  readonly source: string | null;
  readonly sourceName: string;
  readonly session: string | null;
  readonly accounts: ReadonlyArray<string>;
  readonly status: string;
  readonly second: number;
}
export interface Question {
  readonly own: boolean;
  readonly search: string | null;
  readonly filters: Omit<CallFilters, "since">;
  readonly limit: number;
  readonly step?: number;
}

const start = Date.UTC(2026, 11, 1);
const at = (second: number) => new Date(start + second * 1000).toISOString();
const alphabet = "0123456789abcdefghjkmnpqrstvwxyz";
const idOf = (index: number) =>
  ToolCallId.make(
    `call_${"0".repeat(12)}${alphabet[Math.floor(index / 32)] ?? "0"}${alphabet[index % 32] ?? "0"}`,
  );

export const databaseLayer = pgliteLayer();

export const storedCalls = (calls: ReadonlyArray<StoredCall>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`create table organization (id text primary key)`;
    yield* sql`create table "user" (id text primary key)`;
    yield* migrateToolCallLog;
    yield* sql`alter table hosted_tool_call_accounts add column if not exists owner_id text`;
    yield* sql`insert into organization values ('here'), ('elsewhere')`;
    yield* sql`insert into "user" values ('ada'), ('ben')`;
    for (const [index, call] of calls.entries()) {
      yield* sql`insert into hosted_tool_calls (id, organization_id, user_id, user_name, source,
          source_id, source_name, session_id, app_id, app_name, tool, kind, status, approval_id,
          approval_expires_at, started_at)
        values (${idOf(index)}, ${call.organization}, ${call.user}, ${call.userName}, 'agent',
          ${call.source}, ${call.sourceName}, ${call.session}, ${call.app}, ${call.appName},
          ${call.tool}, ${call.kind}, ${call.status},
          ${call.status === "awaiting-approval" ? `apr_${index}` : null},
          ${call.status === "awaiting-approval" ? at(3) : null}::timestamptz,
          ${at(call.second)}::timestamptz)`;
      for (const [place, account] of call.accounts.entries())
        yield* sql`insert into hosted_tool_call_accounts
            (call_id, account_id, account_name, shared, owner_id)
          values (${idOf(index)}, ${`acc_${index}_${place}`}, ${account}, false, 'ada')`;
    }

    const input = (question: Question) => {
      const match: CallMatch = {
        filters: { since: at(1), ...question.filters },
        search:
          question.search === null
            ? undefined
            : { ilikePattern: `%${question.search}%`, viewer: "ada", nameableAppsJson: null },
      };
      return {
        scope: {
          organization: "here",
          onlyUser: question.own ? "ada" : null,
          keptSince: at(0),
        },
        now: at(6),
        match,
        limit: question.limit,
      };
    };
    const limits = (step: number): WalkLimits => ({
      ...toolCallWalk,
      wholeMs: 0,
      budgetMs: 0,
      fewestCalls: 1,
      firstCalls: step,
      mostCalls: step,
    });
    const inSteps = (step: number) => ({
      ...toolCallSteps,
      ...limits(step),
      wholeCost: 0,
      countMs: 60_000,
      pauseMs: 0,
    });
    return {
      whole: (question: Question) => {
        const { scope, now, match } = input(question);
        return sql`select c.id from hosted_tool_calls c
          where ${callMatching(sql, { scope, now, match })}
          order by c.started_at desc, c.id desc`.pipe(
          Effect.map((rows) => rows.map((row) => String(row["id"]))),
        );
      },
      keepLooking: (question: Question, oneConnection: boolean) =>
        Effect.gen(function* () {
          const pages: Array<FoundCalls> = [];
          let after: FoundCalls["next"];
          do {
            const page: FoundCalls = yield* findCalls(
              sql,
              { ...input(question), after },
              (oneConnection ? inSteps : limits)(question.step ?? 1),
            );
            pages.push(page);
            after = page.next;
          } while (after !== undefined && pages.length <= 2 * calls.length + 2);
          return { pages, ids: pages.flatMap((page) => page.ids) as ReadonlyArray<string> };
        }),
      counted: (question: Question, most: number) =>
        countInSteps(sql, input(question), most, inSteps(question.step ?? 1)),
      atOnce: (question: Question, oneConnection: boolean) =>
        findCalls(
          sql,
          { ...input(question), after: undefined },
          oneConnection
            ? { ...toolCallSteps, wholeCost: Number.MAX_VALUE, pauseMs: 0 }
            : toolCallWalk,
        ),
      slowly: (question: Question, firstCalls: number) =>
        Effect.gen(function* () {
          yield* sql`create or replace function read_in_time() returns boolean language plpgsql volatile
            cost 0.0001 as $$
            declare
              same boolean := current_setting('walk.statement', true) = statement_timestamp()::text;
              seen integer := case when same then current_setting('walk.seen')::integer else 0 end + 1;
            begin
              perform set_config('walk.statement', statement_timestamp()::text, true);
              perform set_config('walk.seen', seen::text, true);
              if seen > 12 then
                raise exception 'canceling statement due to statement timeout'
                  using errcode = 'query_canceled';
              end if;
              return true;
            end $$`;
          yield* sql`set local enable_seqscan = off`;
          yield* sql`set local enable_bitmapscan = off`;
          yield* sql`set local enable_sort = off`;
          yield* sql`alter table hosted_tool_calls rename to stored_tool_calls`;
          yield* sql`create view hosted_tool_calls as select * from stored_tool_calls
            where read_in_time()`;
          const found = yield* findCalls(
            sql,
            { ...input(question), after: undefined },
            { ...toolCallWalk, budgetMs: 0, firstCalls, fewestCalls: 1, mostCalls: firstCalls },
          );
          yield* sql`drop view hosted_tool_calls`;
          yield* sql`alter table stored_tool_calls rename to hosted_tool_calls`;
          return found;
        }),
    };
  });
