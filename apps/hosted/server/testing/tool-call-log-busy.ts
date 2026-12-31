import { Effect, Fiber, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { pgliteLayer } from "../../../../packages/fumadb-effect/src/implementation/pglite.ts";
import { CurrentUserId } from "../src/contracts/auth.ts";
import { HostedExecutor } from "../src/contracts/executor.ts";
import { GroupDatabase } from "../src/contracts/groups.ts";
import { CurrentOrganization, OrganizationId } from "../src/contracts/organization.ts";
import { toolCallSteps } from "../src/contracts/tool-call-log.ts";
import { migrateToolCallLog } from "../src/implementation/tool-call-log-migration.ts";
import { listCalls } from "../src/implementation/tool-call-log-reads.ts";
import { countInSteps, ToolCallLogSteps } from "../src/implementation/tool-call-log-walk.ts";

export const databaseLayer = pgliteLayer();
export const mostCallsInStep = 500;

const count = (rows: ReadonlyArray<object>) =>
  Number((rows[0] as { readonly count?: unknown } | undefined)?.count);

const steps = {
  ...toolCallSteps,
  budgetMs: 60_000,
  countMs: 60_000,
  stepMs: 60_000,
  firstCalls: 100,
  mostCalls: mostCallsInStep,
  wholeCost: toolCallSteps.wholeCost / 20,
  pauseMs: 1,
};

export const busyLog = (calls: number) =>
  Effect.gen(function* () {
    const rare = Math.floor((calls * 2) / 3);
    const sql = yield* SqlClient.SqlClient;
    yield* sql`create table organization (id text primary key)`;
    yield* sql`create table "user" (id text primary key, name text, email text, image text)`;
    yield* sql`create table member (id text, "organizationId" text, "userId" text)`;
    yield* sql`create table "mcpGrant" (id text, "clientId" text)`;
    yield* sql`create table "oauthClient" ("clientId" text, icon text)`;
    yield* migrateToolCallLog;
    yield* sql`alter table hosted_tool_call_accounts add column if not exists owner_id text`;
    yield* sql`insert into organization values ('here')`;
    yield* sql`insert into "user" (id, email) values ('ada', 'ada@example.com'), ('ben', 'ben@example.com')`;
    yield* sql`insert into member values ('1', 'here', 'ada'), ('2', 'here', 'ben')`;
    yield* sql`insert into member select 'quiet_' || n, 'here', 'quiet_' || n
      from generate_series(1, 6) n`;
    yield* sql`with added as (
        insert into hosted_tool_calls (id, organization_id, user_id, user_name, source, app_id,
          app_name, tool, status, started_at)
        select 'call_' || lpad(n::text, 14, '0'), 'here',
          case when n between ${rare}::integer and ${rare + 4}::integer then 'ada' else 'ben' end, 'Someone', 'agent', 'app_one',
          'Ledger', 'tool_' || n % 10, 'succeeded', now() - make_interval(mins => n)
        from generate_series(1, ${calls}::integer) n
        returning id)
      insert into hosted_tool_call_accounts (call_id, account_id, account_name, shared)
      select id, 'acc_one', 'Work', true from added`;

    const rowsRead = Effect.gen(function* () {
      yield* sql`select pg_stat_force_next_flush()`;
      return count(
        yield* sql`select (seq_tup_read + idx_tup_fetch)::int as count from pg_stat_user_tables
          where relname = 'hosted_tool_calls'`,
      );
    });
    const readBy = <A, E, R>(read: Effect.Effect<A, E, R>) =>
      Effect.gen(function* () {
        const before = yield* rowsRead;
        const answer = yield* read;
        return { answer, rows: (yield* rowsRead) - before };
      });
    const services = Layer.mergeAll(
      Layer.succeed(GroupDatabase, Effect.succeed(sql)),
      Layer.succeed(HostedExecutor, Effect.die("Activity does not use the executor here")),
      Layer.succeed(CurrentUserId, "ada"),
      Layer.succeed(CurrentOrganization, {
        organization: OrganizationId.make("here"),
        role: "owner",
      } as typeof CurrentOrganization.Service),
      Layer.succeed(ToolCallLogSteps, steps),
    );
    // external: Postgres counts the stored calls as changed only once they reach its statistics.
    yield* rowsRead;
    const [age] = yield* sql`
      select to_json(now() - interval '29 days') #>> '{}' as since`;
    const since = String(age?.["since"]);
    return {
      since,
      rowsRead,
      readBy,
      list: (query: Parameters<typeof listCalls>[0]) =>
        listCalls(query).pipe(Effect.provide(services)),
      count: (search: string, most: number) =>
        countInSteps(
          sql,
          {
            scope: { organization: "here", onlyUser: null, keptSince: since },
            now: since,
            match: {
              filters: { since },
              search: { ilikePattern: `%${search}%`, viewer: "ada", nameableAppsJson: null },
            },
          },
          most,
          steps,
        ),
      duringRequests: <A, E>(read: Effect.Effect<A, E>) =>
        Effect.gen(function* () {
          const waited: Array<number> = [];
          let seen = yield* rowsRead;
          const reading = yield* Effect.forkChild(read, { startImmediately: true });
          do {
            yield* Effect.sleep(1);
            const now = yield* rowsRead;
            waited.push(now - seen);
            seen = now;
          } while (reading.pollUnsafe() === undefined);
          const answer = yield* Fiber.join(reading);
          return { answer, longestWait: Math.max(...waited) };
        }).pipe(TestClock.withLive),
    };
  });
