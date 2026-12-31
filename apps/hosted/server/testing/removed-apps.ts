import {
  AppId,
  OwnerId,
  StorageError,
  type App,
  type ResourceLifecycle,
} from "@executor-js/sdk/core";
import { Deferred, Effect, Fiber, Layer } from "effect";
import { SqlClient, Statement } from "effect/sql";
import { TestClock } from "effect/testing";
import {
  backgroundApp,
  backgroundApps,
  backgroundCrypto,
  backgroundDatabase,
  openBackgroundStorage,
  undeployedApp,
} from "../../../../packages/sdk/testing/background-apps.ts";
import { OrganizationId, organizationOwner } from "../src/contracts/organization.ts";
import { migrateOrganizationRemovals } from "../src/implementation/organization-removal-schema.ts";
import { makeOrganizationRemovals } from "../src/implementation/organization-removals.ts";
import { migrateRemovedApps } from "../src/implementation/removed-apps-schema.ts";
import {
  hostedResourceLifecycle,
  organizationAppCreation,
} from "../src/implementation/resource-lifecycle.ts";
import { scratchPostgres } from "../../cloud/testing/scratch-postgres.ts";
import { eraseRemovedApps, recordRemovedApp } from "../src/implementation/removed-apps.ts";
import {
  beginVacuum,
  largestDeletes,
  recordDeletes,
  recordReads,
  saveSearchIndex,
} from "./organization-history.ts";

const organization = OrganizationId.make("org_here");
const owner = OwnerId.make(organizationOwner(organization));
export const busyApp = backgroundApp;
export const otherApp = undeployedApp;
const listingOf = (app: string) => `lst_${app}`;

const saveRuns = (app: string, rows: number, status = "succeeded") =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const at = sql`timestamp '2026-01-01' + (n / 3) * interval '1 second'`;
    yield* sql`insert into executor_scheduled_runs
        (id, schedule_id, app, owner, name, status, scheduled_at, started_at, runner, revision)
      select ${`${app}:${status}:`} || n, 'sch', ${app}, ${owner}, 'nightly', ${status},
        ${at}, ${at}, 'runner', '1' from generate_series(1, ${rows}::int) n`;
  });

const saveRows = (app: string, rows: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const at = sql`timestamp '2026-01-01' + (n / 3) * interval '1 second'`;
    yield* saveRuns(app, rows);
    yield* sql`insert into executor_workflow_runs
        (id, app, owner, start_key, deployment, name, accounts, status, encrypted, created_at, scope)
      select ${app} || n, ${app}, ${owner}, 'key' || n, 'dpl_any', 'nightly', '{}', 'complete',
        '\\x', ${at}, 'app' from generate_series(1, ${rows}::int) n`;
    yield* saveSearchIndex(listingOf(app), app, owner, rows);
  });

export const removedApps = (vacuumed?: string) =>
  Effect.gen(function* () {
    const services = yield* Layer.build(backgroundDatabase);
    const sql = yield* SqlClient.SqlClient.pipe(Effect.provide(services));
    const here = <A, E>(work: Effect.Effect<A, E, SqlClient.SqlClient>) =>
      Effect.provideService(work, SqlClient.SqlClient, sql);
    yield* here(migrateRemovedApps);
    yield* here(migrateOrganizationRemovals);
    let recording = true;
    const { executor } = yield* backgroundApps({
      owner,
      storage: yield* openBackgroundStorage.pipe(Effect.provide(services)),
      hooks: {
        appRemoving: () => Effect.void,
        appLeavingRows: (app) =>
          recordRemovedApp(sql, app).pipe(
            Effect.andThen(Effect.suspend(() => (recording ? Effect.void : new StorageError()))),
            Effect.mapError(() => new StorageError()),
          ),
      } as Partial<ResourceLifecycle> as ResourceLifecycle,
    }).pipe(Effect.provide(services));
    yield* sql`create table hosted_tool_calls (id text)`;
    yield* here(recordDeletes);
    const reads = new Map<string, Set<string>>();
    const minute = Effect.andThen(
      TestClock.adjust("1 minute"),
      TestClock.withLive(Effect.sleep("5 millis")),
    );
    const pass = (options?: Parameters<typeof eraseRemovedApps>[0]) =>
      Effect.gen(function* () {
        const running = yield* here(eraseRemovedApps(options)).pipe(Effect.exit, Effect.forkChild);
        while (running.pollUnsafe() === undefined) yield* minute;
        return (yield* Fiber.join(running))._tag;
      });
    return {
      save: (app: string, rows: number) => here(saveRows(app, rows)),
      saveUnfinished: (app: string) =>
        here(
          Effect.forEach(["running", "ready", "awaiting-approval"], (status) =>
            saveRuns(app, 1, status),
          ),
        ),
      saveLateRun: (app: string) => here(saveRuns(app, 1, "failed")),
      remove: (app: AppId) => Effect.exit(executor.apps.remove({ app, owner })),
      refuseRecords: Effect.sync(() => {
        recording = false;
      }),
      beginOrganizationRemoval: makeOrganizationRemovals(Effect.succeed(sql)).removals.begin(
        organization,
        organization,
      ),
      record: (app: AppId) => recordRemovedApp(sql, { id: app, owner }),
      age: (interval: string) =>
        sql`update hosted_removed_apps set removed_at = now() - ${interval}::interval`,
      pass,
      failingPass: (failAfter: number) => {
        let deletes = 0;
        return pass().pipe(
          Effect.provideService(Statement.CurrentTransformer, (statement) =>
            statement.compile()[0].startsWith('delete from "executor_') && ++deletes > failAfter
              ? Effect.succeed(sql`select * from no_such_table`)
              : Effect.succeed(statement),
          ),
        );
      },
      passWhileAppReturns: (app: AppId, afterGroups: number) => {
        let deletes = 0;
        return pass().pipe(
          Effect.provideService(Statement.CurrentTransformer, (statement) =>
            statement.compile()[0].startsWith('delete from "executor_') && ++deletes === afterGroups
              ? sql`insert into executor_apps (id, code, repository, owner, name,
                    active_deployment, copied_from, created_at, slug)
                  select ${app}, code, repository, owner, 'back', active_deployment, copied_from,
                    created_at, 'back' from executor_apps where id = ${otherApp}`.pipe(
                  Effect.orDie,
                  Effect.as(statement),
                )
              : Effect.succeed(statement),
          ),
        );
      },
      passDuringVacuum: Effect.gen(function* () {
        if (vacuumed !== undefined) yield* here(beginVacuum(vacuumed, 200_000));
        const running = yield* here(eraseRemovedApps()).pipe(Effect.exit, Effect.forkChild);
        while (running.pollUnsafe() === undefined) yield* minute;
        yield* sql`delete from pg_temp.pg_stat_progress_vacuum`;
        return (yield* Fiber.join(running))._tag;
      }),
      largestDeletes: here(largestDeletes),
      readingPass: recordReads(sql, reads)(pass()),
      reads: Effect.sync(() =>
        Object.fromEntries([...reads].map(([table, seen]) => [table, [...seen]])),
      ),
      listed: Effect.map(executor.schedules.runs({ owner, apps: [busyApp, otherApp] }), (runs) =>
        runs.map((run) => run.app),
      ),
      left: (app: string) =>
        Effect.gen(function* () {
          const [found] = yield* sql<{ readonly n: ReadonlyArray<number> }>`select array[
            (select count(*) from executor_scheduled_runs where app = ${app}),
            (select count(*) from executor_workflow_runs where app = ${app}),
            (select count(*) from executor_tool_search where listing = ${listingOf(app)}),
            (select count(*) from executor_tool_search_definitions where listing = ${listingOf(app)}),
            (select count(*) from executor_tool_search_listings where app = ${app})]::int[] as n`;
          return found?.n;
        }),
      records: Effect.map(
        sql<{ readonly app: string }>`select app from hosted_removed_apps order by app`,
        (rows) => rows.map((row) => row.app),
      ),
      present: (app: AppId) =>
        Effect.map(sql`select 1 from executor_apps where id = ${app}`, (rows) => rows.length === 1),
    };
  });

export const createWhileErasing = Effect.fnUntraced(function* (first: "app" | "job") {
  const services = yield* Layer.build(Layer.merge(scratchPostgres, backgroundCrypto));
  return yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`create table organization (id text primary key)`;
    yield* sql`create table "user" (id text primary key)`;
    yield* sql`create table hosted_groups (id text primary key, organization_id text not null)`;
    yield* sql`insert into organization values (${organization})`;
    yield* backgroundApps({ owner, storage: yield* openBackgroundStorage });
    yield* migrateRemovedApps;
    yield* sql`create table hosted_app_access (id text primary key, organization_id text not null,
      creator_id text, audience text not null)`;
    const { hooks } = yield* hostedResourceLifecycle;
    const app = AppId.make("app_again");
    yield* saveRows(app, 450);
    yield* recordRemovedApp(sql, { id: app, owner });
    const holdsLock = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const hold = Effect.andThen(Deferred.succeed(holdsLock, undefined), Deferred.await(release));
    const create = sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`insert into executor_apps (id, code, repository, owner, name,
            active_deployment, copied_from, created_at, slug)
          select ${app}, code, repository, owner, 'again', active_deployment, copied_from,
            created_at, 'again' from executor_apps where id = ${otherApp}`;
        yield* saveRuns(app, 1, "failed");
        yield* organizationAppCreation(hooks.appCreated({ id: app, owner } as App));
        if (first === "app") yield* hold;
      }),
    );
    let deletes = 0;
    const erase = eraseRemovedApps().pipe(
      Effect.provideService(Statement.CurrentTransformer, (statement) =>
        first === "job" &&
        statement.compile()[0].startsWith('delete from "executor_') &&
        ++deletes === 1
          ? Effect.as(hold, statement)
          : Effect.succeed(statement),
      ),
    );
    const [leading, following] = first === "app" ? [create, erase] : [erase, create];
    const holder = yield* Effect.forkChild(leading);
    yield* Deferred.await(holdsLock);
    const waiter = yield* Effect.forkChild(following);
    const waits = sql`select 1 from pg_stat_activity where wait_event_type = 'Lock'`;
    while (waiter.pollUnsafe() === undefined && (yield* waits).length === 0)
      yield* Effect.sleep("20 millis");
    const waited = waiter.pollUnsafe() === undefined;
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(holder);
    yield* Fiber.join(waiter);
    const [runs] = yield* sql<{ readonly earlier: number; readonly own: number }>`select
        count(*) filter (where status = 'succeeded')::int as earlier,
        count(*) filter (where status = 'failed')::int as own
      from executor_scheduled_runs where app = ${app}`;
    return { waited, ...runs };
  }).pipe(Effect.provide(services));
});
