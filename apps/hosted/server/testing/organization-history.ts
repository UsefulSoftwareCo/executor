import { createDataStepJournal, runDataSteps } from "@executor-js/app-management/data-steps";
import { Effect, Fiber, Layer } from "effect";
import { SqlClient, Statement } from "effect/sql";
import { TestClock } from "effect/testing";
import {
  backgroundApp,
  backgroundApps,
  backgroundDatabase,
  openBackgroundStorage,
  versionOf,
} from "../../../../packages/sdk/testing/background-apps.ts";
import { SessionAuthentication } from "../src/contracts/auth.ts";
import { HostedExecutor } from "../src/contracts/executor.ts";
import {
  OrganizationIcons,
  OrganizationId,
  organizationOwner,
} from "../src/contracts/organization.ts";
import {
  OrganizationBilling,
  OrganizationRemovalFailed,
  OrganizationRemovals,
  type OrganizationRemovalStepRunner,
} from "../src/contracts/organization-removal.ts";
import { removeOrganizationDurably } from "../src/implementation/organization-removal.ts";
import { migrateOrganizationRemovals } from "../src/implementation/organization-removal-schema.ts";
import {
  makeOrganizationRemovals,
  ownerPresent,
} from "../src/implementation/organization-removals.ts";
import { migrateToolCallLog } from "../src/implementation/tool-call-log-migration.ts";

const removed = OrganizationId.make("org_here");
const neighbour = OrganizationId.make("org_elsewhere");
const tables = [
  "executor_scheduled_runs",
  "executor_workflow_runs",
  "hosted_tool_calls",
  "executor_deployments",
  "executor_tool_search",
  "executor_tool_search_definitions",
] as const;
const versions = 45;

const saveHistory = (organization: OrganizationId, rows: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const owner = organizationOwner(organization);
    const version = versionOf(backgroundApp, "active");
    const times = sql`from generate_series(1, ${rows}::int) n`;
    const at = sql`timestamp '2026-01-01' + (n / 3) * interval '1 second'`;
    yield* sql`insert into executor_scheduled_runs
        (id, schedule_id, app, owner, name, status, scheduled_at, started_at, runner, revision)
      select ${organization} || n, 'sch', ${backgroundApp}, ${owner}, 'nightly', 'succeeded',
        ${at}, ${at}, 'runner', '1' ${times}`;
    yield* sql`insert into executor_workflow_runs
        (id, app, owner, start_key, deployment, name, accounts, status, encrypted, created_at, scope)
      select ${organization} || n, ${backgroundApp}, ${owner}, ${organization} || n, ${version},
        'nightly', '{}', 'complete', '\\x', ${at}, 'app' ${times}`;
    yield* sql`insert into hosted_tool_calls
        (id, organization_id, app_id, app_name, tool, source, status, started_at)
      select ${organization} || n, ${organization}, ${backgroundApp}, 'Notes', 'count', 'agent',
        'succeeded', ${at} ${times}`;
    yield* sql`insert into executor_deployments
        (id, code, owner, build, requirements, created_at, file_count)
      select 'dpl_' || ${organization} || n, 'old', ${owner}, 'bld_old', '{}', timestamp '2026-01-01', 1
      from generate_series(1, ${versions}::int) n`;
  });

export const saveSearchIndex = (listing: string, app: string, owner: string, rows: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into executor_tool_search_listings
        (listing, owner, app, deployment, target, at, digest, routers)
      values (${listing}, ${owner}, ${app}, 'dpl_any', '{}', 0, '', '[]')`;
    yield* sql`insert into executor_tool_search
        (id, listing, name, read_only, terms, length, signature, tool, definitions)
      select ${listing} || ':' || n, ${listing}, 'tool' || n, true, 'count', 1, '', '{}', '[]'
      from generate_series(1, ${rows}::int) n`;
    yield* sql`insert into executor_tool_search_definitions (id, listing, position, definition)
      select ${listing} || ':' || n, ${listing}, n, '{}' from generate_series(1, ${rows}::int) n`;
  });

export const searchRowsOf = (listing: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const [found] = yield* sql<{ readonly n: ReadonlyArray<number> }>`select array[
      (select count(*) from executor_tool_search where listing = ${listing}),
      (select count(*) from executor_tool_search_definitions where listing = ${listing})]::int[] as n`;
    return found?.n;
  });

const saveUnfinishedWork = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const owner = organizationOwner(removed);
  const at = sql`timestamp '2026-01-01'`;
  for (const status of ["ready", "awaiting-approval"])
    yield* sql`insert into executor_scheduled_runs
        (id, schedule_id, app, owner, name, status, scheduled_at, started_at, runner, revision)
      values (${status}, 'sch', ${backgroundApp}, ${owner}, 'nightly', ${status}, ${at}, ${at}, 'runner', '1')`;
  yield* sql`insert into executor_workflow_runs
      (id, app, owner, start_key, deployment, name, accounts, status, encrypted, created_at, scope)
    values ('unfinished', ${backgroundApp}, ${owner}, 'unfinished', ${`dpl_${removed}1`}, 'nightly',
      '{}', 'running', '\\x', ${at}, 'app')`;
});

export const recordDeletes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table deletes (source text not null, rows int not null)`;
  yield* sql`create function record_delete() returns trigger language plpgsql as
    'begin insert into deletes select tg_table_name, count(*) from gone; return null; end'`;
  for (const table of tables)
    yield* sql`create trigger record_delete after delete on ${sql(table)}
      referencing old table as gone for each statement execute function record_delete()`;
});

export const largestDeletes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [largest] = yield* sql<{
    readonly rows: Readonly<Record<string, number>> | null;
  }>`select json_object_agg(source, rows) as rows
    from (select source, max(rows) as rows from deletes where rows > 0 group by source) by_table`;
  return largest?.rows ?? {};
});

// external: Postgres finds a temporary table before the system view of the same name.
export const beginVacuum = (table: string, pages: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`create temp table pg_stat_progress_vacuum as select 1 as pid`;
    yield* sql`create temp table pg_locks as select 1 as pid, 'ShareUpdateExclusiveLock' as mode,
      ${table}::regclass::oid as relation,
      (select oid from pg_database where datname = current_database()) as database`;
    yield* sql`update pg_class set relpages = ${pages} where oid = ${table}::regclass`;
  });

interface Plan {
  readonly "Node Type": string;
  readonly "Index Name"?: string;
  readonly Plans?: ReadonlyArray<Plan>;
}
type Explained = { readonly "QUERY PLAN": ReadonlyArray<{ readonly Plan: Plan }> };

const steps = (plan: Plan): ReadonlyArray<string> => [
  plan["Index Name"] ?? plan["Node Type"],
  ...(plan.Plans ?? []).flatMap(steps),
];

export const recordReads = (sql: SqlClient.SqlClient, reads: Map<string, Set<string>>) =>
  Effect.provideService(Statement.CurrentTransformer, (statement) => {
    const [, table] = /^select id, .* as at from "(\w+)"/su.exec(statement.compile()[0]) ?? [];
    if (table === undefined) return Effect.succeed(statement);
    return sql<Explained>`explain (format json) ${statement}`.pipe(
      Effect.map((rows) => {
        const seen = reads.get(table) ?? new Set();
        for (const row of rows)
          for (const { Plan: plan } of row["QUERY PLAN"])
            for (const step of steps(plan)) seen.add(step);
        reads.set(table, seen);
        return statement;
      }),
      Effect.orDie,
    );
  });

const stored = (organization: OrganizationId) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const owner = organizationOwner(organization);
    const [found] = yield* sql<{ readonly n: ReadonlyArray<number> }>`select array[
      (select count(*) from executor_scheduled_runs where owner = ${owner}),
      (select count(*) from executor_workflow_runs where owner = ${owner}),
      (select count(*) from hosted_tool_calls where organization_id = ${organization}),
      (select count(*) from executor_deployments where owner = ${owner} and code = 'old')]::int[] as n`;
    return found?.n;
  });

const stepRecords = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    readonly owner: string;
    readonly n: number;
  }>`select owner, count(*)::int as n
    from private_hosted_data_step_items group by owner order by owner`;
  return Object.fromEntries(rows.map(({ owner, n }) => [owner, n]));
});

const lateDataStep = runDataSteps(
  [
    {
      name: "rebuild",
      retry: ["failed"],
      applyRun: "late",
      items: Effect.succeed(
        [removed, neighbour].map((organization) => ({
          id: `${organization}_late`,
          owner: organizationOwner(organization),
          run: (_mode, { record }) => record("failed").pipe(Effect.orDie, Effect.as("undeployed")),
        })),
      ),
    },
  ],
  { journal: "private_hosted", mode: "apply", report: "late", exclusive: true, ownerPresent },
);

export const removalOfLongHistory = (
  rows: number,
  vacuum?: { readonly table: string; readonly pages: number; readonly minutes: number },
) =>
  Effect.gen(function* () {
    const storage = yield* Layer.build(backgroundDatabase);
    return yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`create table organization (id text primary key)`;
      yield* sql`create table "user" (id text primary key)`;
      yield* sql`insert into organization values (${removed}), (${neighbour})`;
      const { executor } = yield* backgroundApps({
        owner: organizationOwner(removed),
        storage: yield* openBackgroundStorage,
      });
      yield* migrateOrganizationRemovals;
      yield* migrateToolCallLog;
      yield* createDataStepJournal("private_hosted");
      yield* sql`insert into private_hosted_data_step_items (name, run, item, owner, outcome, pass)
        select 'rebuild', 'apply', split_part(owner, ':', 2) || n, owner, 'rebuilt', 1
        from unnest(${[organizationOwner(removed), organizationOwner(neighbour)]}::text[]) owner,
          generate_series(1, 3) n`;
      yield* saveHistory(removed, rows);
      yield* saveHistory(neighbour, 10);
      yield* saveUnfinishedWork;
      yield* saveSearchIndex("here", backgroundApp, organizationOwner(removed), rows);
      yield* saveSearchIndex("elsewhere", "app_elsewhere", organizationOwner(neighbour), 10);
      yield* recordDeletes;
      yield* sql`analyze`;
      const reads = new Map<string, Set<string>>();
      const { removals } = makeOrganizationRemovals(Effect.succeed(sql), "1 second");
      yield* removals.begin(removed, removed);
      if (vacuum !== undefined) yield* beginVacuum(vacuum.table, vacuum.pages);
      const started: Array<string> = [];
      let fullReadsForRecord: number | undefined;
      const fullReadsOfCalls = Effect.gen(function* () {
        yield* sql`select pg_stat_force_next_flush()`;
        const [table] = yield* sql<{ readonly n: number }>`select seq_scan::int as n
          from pg_stat_user_tables where relname = 'hosted_tool_calls'`;
        return table?.n ?? 0;
      }).pipe(Effect.orDie);
      let atCancellation: ReadonlyArray<number> | undefined;
      let atPurge: ReadonlyArray<number> | undefined;
      let searchAtPurge: ReadonlyArray<number> | undefined;
      const finishWork = Effect.gen(function* () {
        atPurge = yield* stored(removed);
        searchAtPurge = yield* searchRowsOf("here");
        yield* sql`update executor_workflow_runs set status = 'complete' where id = 'unfinished'`;
      }).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.orDie);
      const finishFirstRun = Effect.orDie(
        sql`update executor_scheduled_runs set status = 'succeeded' where id = 'ready'`,
      );
      const steps: OrganizationRemovalStepRunner = (step, _retries, work) =>
        Effect.suspend(() => {
          const before =
            step === "purge-owner-store"
              ? finishWork
              : step === "clear-history" && started.includes(step)
                ? finishFirstRun
                : Effect.void;
          started.push(step);
          return Effect.mapError(
            Effect.andThen(before, work),
            () => new OrganizationRemovalFailed({ organization: removed, step }),
          );
        });
      const running = yield* removeOrganizationDurably(removed, steps).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(HostedExecutor, Effect.succeed(executor)),
            Layer.succeed(SessionAuthentication, {
              removeOrganization: (_organization, deleteRecord) =>
                Effect.gen(function* () {
                  const before = yield* fullReadsOfCalls;
                  yield* deleteRecord;
                  fullReadsForRecord = (yield* fullReadsOfCalls) - before;
                  return { logo: null };
                }),
            } as Partial<SessionAuthentication["Service"]> as SessionAuthentication["Service"]),
            Layer.succeed(OrganizationIcons, {} as OrganizationIcons["Service"]),
            Layer.succeed(OrganizationRemovals, removals),
            Layer.succeed(OrganizationBilling, {
              cancel: (organization) =>
                stored(organization).pipe(
                  Effect.provideService(SqlClient.SqlClient, sql),
                  Effect.map((left) => {
                    atCancellation = left;
                  }),
                ),
            }),
          ),
        ),
        recordReads(sql, reads),
        Effect.exit,
        Effect.forkChild,
      );
      const minute = Effect.andThen(
        TestClock.adjust("1 minute"),
        TestClock.withLive(Effect.sleep("5 millis")),
      );
      for (let passed = 0; passed < (vacuum?.minutes ?? 0); passed++) yield* minute;
      const duringVacuum = yield* stored(removed);
      if (vacuum !== undefined) yield* sql`delete from pg_temp.pg_stat_progress_vacuum`;
      while (running.pollUnsafe() === undefined) yield* minute;
      yield* lateDataStep;
      return {
        finished: (yield* Fiber.join(running))._tag,
        turns: started.filter((step) => step === "clear-history").length,
        largestDeletes: yield* largestDeletes,
        reads: Object.fromEntries([...reads].map(([table, seen]) => [table, [...seen]])),
        atCancellation,
        atPurge,
        searchAtPurge,
        searchElsewhere: yield* searchRowsOf("elsewhere"),
        fullReadsForRecord,
        duringVacuum,
        left: yield* stored(removed),
        elsewhere: yield* stored(neighbour),
        stepRecords: yield* stepRecords,
      };
    }).pipe(Effect.provide(storage));
  });
