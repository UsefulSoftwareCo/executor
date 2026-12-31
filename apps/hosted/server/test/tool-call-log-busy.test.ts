import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { AppId } from "@executor-js/sdk/core";
import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { memberChoices } from "../src/implementation/tool-call-log-choices.ts";
import { findCalls } from "../src/implementation/tool-call-log-walk.ts";
import { refreshToolCallStatistics } from "../src/implementation/tool-call-log.ts";
import { busyLog, databaseLayer, mostCallsInStep } from "../testing/tool-call-log-busy.ts";
import declarations from "./tool-call-log-busy.verifies.ts";

const stored = 20_000;

tests(declarations, {
  "requests-run-during-a-read": property(
    {},
    () =>
      Effect.gen(function* () {
        const log = yield* busyLog(stored);
        const sql = yield* SqlClient.SqlClient;
        yield* sql`analyze`;
        const readsOfEachCall = ["found the end of the step", "checked"];
        const pageAfterLastStep = 50;
        const longest = readsOfEachCall.length * mostCallsInStep + pageAfterLastStep;

        const listing = yield* log.duringRequests(
          log.list({ range: "30d", search: "no such call" }),
        );
        expect(listing.answer).toMatchObject({ items: [], total: 0, totalCapped: false });
        expect(listing.longestWait, "calls read before a request ran").toBeLessThanOrEqual(longest);

        const counting = yield* log.duringRequests(log.count("tool_", 10_000));
        expect(counting.answer).toBe(10_000);
        expect(counting.longestWait, "calls read before a request ran").toBeLessThanOrEqual(
          longest,
        );
      }).pipe(Effect.provide(databaseLayer)),
    { runs: 1 },
  ),
  "requests-run-while-a-filter-finds-nothing": property(
    {},
    () =>
      Effect.gen(function* () {
        const log = yield* busyLog(stored);
        const sql = yield* SqlClient.SqlClient;
        yield* sql`update hosted_tool_calls set app_id = 'app_old'
          where started_at < now() - interval '8 days'`;
        yield* sql`vacuum analyze hosted_tool_calls`;
        const listing = yield* log.duringRequests(
          log.list({ range: "7d", app: AppId.make("app_old") }),
        );
        expect(listing.answer).toMatchObject({ items: [], total: 0, totalCapped: false });
        expect(listing.longestWait, "calls read before a request ran").toBeLessThanOrEqual(
          2 * mostCallsInStep,
        );
      }).pipe(Effect.provide(databaseLayer)),
    { runs: 1 },
  ),
  "a-page-reads-few-calls": property(
    {},
    () =>
      Effect.gen(function* () {
        const log = yield* busyLog(stored);
        const sql = yield* SqlClient.SqlClient;
        yield* sql`vacuum hosted_tool_calls`;
        const forgetChangesAsARestartDoes = sql`select pg_stat_reset()`;
        yield* forgetChangesAsARestartDoes;
        yield* refreshToolCallStatistics("hosted_tool_calls");
        const limit = 50;
        const page = yield* log.readBy(
          Effect.gen(function* () {
            const { ids } = yield* findCalls(sql, {
              scope: { organization: "here", onlyUser: null, keptSince: log.since },
              now: log.since,
              match: { filters: { since: log.since }, search: undefined },
              after: undefined,
              limit,
            });
            return yield* sql`select id, tool from hosted_tool_calls where ${sql.in("id", ids)}`;
          }),
        );
        expect(page.answer).toHaveLength(limit);
        expect(page.rows, "calls read for one page").toBeLessThanOrEqual(4 * limit);

        yield* refreshToolCallStatistics("hosted_tool_calls");
        yield* log.rowsRead;
        expect(
          yield* sql`select analyze_count::int as times from pg_stat_user_tables
            where relname = 'hosted_tool_calls'`,
          "an unchanged log is not looked through again",
        ).toEqual([{ times: 1 }]);
      }).pipe(Effect.provide(databaseLayer)),
    { runs: 1 },
  ),
  "choices-read-few-calls": property(
    {},
    () =>
      Effect.gen(function* () {
        const log = yield* busyLog(3 * stored);
        const sql = yield* SqlClient.SqlClient;
        const scope = { organization: "here", since: log.since };
        yield* sql`analyze`;
        const members = yield* log.readBy(memberChoices(sql, scope, true));
        expect(members.answer).toHaveLength(2);
        expect(members.rows, "calls read to name two members").toBeLessThanOrEqual(200);
      }).pipe(Effect.provide(databaseLayer)),
    { runs: 1 },
  ),
});
