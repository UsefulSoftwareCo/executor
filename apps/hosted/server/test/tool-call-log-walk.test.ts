import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { databaseLayer, storedCalls } from "../testing/tool-call-log-walk.ts";
import declarations from "./tool-call-log-walk.verifies.ts";

const Call = Schema.Struct({
  organization: Schema.Literals(["here", "here", "here", "elsewhere"]),
  user: Schema.NullOr(Schema.Literals(["ada", "ben"])),
  userName: Schema.Literals(["Ada", "Ada Lovelace", "Ben"]),
  app: Schema.Literals(["app_one", "app_two"]),
  appName: Schema.Literals(["Ledger", "Books", "Notes"]),
  tool: Schema.NullOr(Schema.Literals(["list", "read", "write"])),
  kind: Schema.NullOr(Schema.Literals(["query", "mutation"])),
  source: Schema.NullOr(Schema.Literals(["src_one", "src_two"])),
  sourceName: Schema.Literals(["Claude", "Cursor"]),
  session: Schema.NullOr(Schema.Literals(["ses_one"])),
  accounts: Schema.Array(Schema.Literals(["Work", "Workshop", "Ledger account"])).check(
    Schema.isMaxLength(3),
  ),
  status: Schema.Literals(["succeeded", "succeeded", "failed", "awaiting-approval"]),
  second: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 12 })),
});
const Asked = Schema.Struct({
  own: Schema.Boolean,
  search: Schema.NullOr(Schema.Literals(["ledger", "ada", "claude", "work", "rea", "nothing"])),
  filters: Schema.Struct({
    app: Schema.optionalKey(Schema.Literals(["app_one", "app_two"])),
    tool: Schema.optionalKey(Schema.Literals(["list", "write"])),
    kind: Schema.optionalKey(Schema.Literals(["query", "mutation", "unrecorded"])),
    agent: Schema.optionalKey(Schema.Literals(["src_one"])),
    member: Schema.optionalKey(Schema.Literals(["ada"])),
    session: Schema.optionalKey(Schema.Literals(["ses_one"])),
    status: Schema.optionalKey(Schema.Literals(["failed", "expired"])),
  }),
  limit: Schema.Literals([1, 2, 5]),
  step: Schema.Literals([1, 2, 3, 7]),
});

tests(declarations, {
  "steps-find-what-one-read-finds": property(
    {
      calls: Schema.Array(Call).check(Schema.isBetweenLength(8, 30)),
      asked: Schema.Array(Asked).check(Schema.isBetweenLength(1, 8)),
    },
    ({ calls, asked }) =>
      Effect.gen(function* () {
        const log = yield* storedCalls(calls);
        for (const question of asked) {
          const whole = yield* log.whole(question);
          for (const oneConnection of [false, true]) {
            const walked = yield* log.keepLooking(question, oneConnection);
            expect(walked.ids).toEqual(whole);
            for (const page of walked.pages) {
              expect(page.ids.length).toBeLessThanOrEqual(question.limit);
              if (page.ids.length < question.limit && page.next !== undefined)
                expect(page.searchedTo).toBe(page.next.startedAt);
              if (page.searchedTo !== undefined) expect(page.next).toBeDefined();
            }
            expect(walked.pages.at(-1)).toMatchObject({ next: undefined, searchedTo: undefined });
            expect((yield* log.atOnce(question, oneConnection)).ids).toEqual(
              whole.slice(0, question.limit),
            );
          }
        }
      }).pipe(Effect.provide(databaseLayer)),
    {
      runs: 6,
      regressions: {
        "every way of asking, over calls that share their moments": {
          calls: [0, 1, 2, 3, 4, 5].flatMap((round) =>
            (["Ledger", "Books"] as const).flatMap((appName) => [
              {
                organization: "here" as const,
                user: "ada" as const,
                userName: "Ada" as const,
                app: "app_one" as const,
                appName,
                tool: round % 2 === 0 ? ("list" as const) : ("write" as const),
                kind: ([null, "query", "mutation"] as const)[round % 3] ?? null,
                source: "src_one" as const,
                sourceName: "Claude" as const,
                session: "ses_one" as const,
                accounts: round === 5 ? (["Work", "Workshop"] as const) : [],
                status: "succeeded" as const,
                second: 2 + Math.floor(round / 2),
              },
            ]),
          ),
          asked: ([1, 2, 3, 7] as const).flatMap((step) => [
            ...(["query", "mutation", "unrecorded"] as const).map((kind) => ({
              own: false,
              search: null,
              filters: { kind },
              limit: 2 as const,
              step,
            })),
            ...([null, "ledger", "work", "nothing"] as const).flatMap((search) => [
              { own: false, search, filters: {}, limit: 5 as const, step },
              {
                own: true,
                search,
                filters: { agent: "src_one" as const, tool: "write" as const },
                limit: 2 as const,
                step,
              },
            ]),
          ]),
        },
      },
    },
  ),
  "steps-count-what-one-read-finds": property(
    {
      calls: Schema.Array(Call).check(Schema.isBetweenLength(8, 30)),
      asked: Schema.Array(Asked).check(Schema.isBetweenLength(1, 8)),
      most: Schema.Literals([3, 100]),
    },
    ({ calls, asked, most }) =>
      Effect.gen(function* () {
        const log = yield* storedCalls(calls);
        for (const question of asked)
          expect(yield* log.counted(question, most)).toBe(
            Math.min((yield* log.whole(question)).length, most),
          );
      }).pipe(Effect.provide(databaseLayer)),
    { runs: 6 },
  ),
  "a-slow-read-becomes-steps": property(
    {},
    () =>
      Effect.gen(function* () {
        const log = yield* storedCalls(
          Array.from({ length: 30 }, (_, second) => ({
            organization: "here",
            user: "ada",
            userName: "Ada",
            app: "app_one",
            appName: "Ledger",
            tool: second === 29 ? "write" : "read",
            kind: "query",
            source: null,
            sourceName: "Claude",
            session: null,
            accounts: [],
            status: "succeeded",
            second,
          })),
        );
        const sql = yield* SqlClient.SqlClient;
        const changedPlan = sql`select name from pg_settings
          where (name like 'enable%' or name like '%parallel%') and setting <> reset_val`;
        const found = yield* sql.withTransaction(
          Effect.gen(function* () {
            const asked = { own: false, search: "nothing", filters: {}, limit: 5 };
            const slow = yield* log.slowly(asked, 4);
            const slowSteps = yield* log.slowly(asked, 32);
            const [after] = yield* sql`show statement_timeout`;
            return { slow, slowSteps, after, plan: yield* changedPlan };
          }),
        );
        expect(found.slow).toMatchObject({ walked: true, ids: [] });
        expect(found.slow.searchedTo).toBeDefined();
        expect(found.slowSteps).toMatchObject({
          walked: true,
          ids: [],
          searchedTo: found.slow.searchedTo,
        });
        expect(found.after).toEqual({ statement_timeout: "5s" });
        const quick = yield* sql.withTransaction(
          Effect.gen(function* () {
            const answer = yield* log.atOnce(
              { own: false, search: null, filters: {}, limit: 5 },
              false,
            );
            const [after] = yield* sql`show statement_timeout`;
            return { answer, after, plan: yield* changedPlan };
          }),
        );
        expect(quick.answer).toMatchObject({ walked: false, ids: { length: 5 } });
        expect(quick.after).toEqual({ statement_timeout: "5s" });
        expect(quick.plan).toEqual([]);
      }).pipe(Effect.provide(databaseLayer)),
    { runs: 1 },
  ),
});
