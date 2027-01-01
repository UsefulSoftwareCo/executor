import {
  HostedExecutor,
  migrateOrganizationRemovalStates,
  OrganizationAppData,
  OrganizationIcons,
  OrganizationId,
  OrganizationRemovalFailed,
  OrganizationRemovals,
  OrganizationRemovalUnavailable,
  organizationOwner,
  removeOrganizationDurably,
  SessionAuthentication,
  type OrganizationRemovalRecord,
  type OrganizationRemovalStepRunner,
} from "@executor-js/hosted-server";
import { AppId } from "@executor-js/sdk/core";
import { Effect, Exit, Fiber, Layer, Logger } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { ErasureStoreFailed, ErasureStores } from "../src/contracts/app-erasure.ts";
import type { OrganizationErase } from "../src/contracts/organization-erase.ts";
import { eraseBrake } from "../src/implementation/erase-brake.ts";
import {
  eraseAppsAgain,
  giveBackApps,
  organizationAppData,
} from "../src/implementation/organization-app-data.ts";

const gone = OrganizationId.make("org_gone");
export const otherOrganization = OrganizationId.make("org_other");
const manyVersions = 45;
const manyFiles = 1_600;

interface MadeUpApp {
  readonly id: string;
  readonly organization: "org_gone" | "org_other";
  readonly hosted: boolean;
  readonly versions: ReadonlyArray<{ readonly id: string; readonly build: string }>;
  readonly files: number;
}

const app = (
  organization: MadeUpApp["organization"],
  number: number,
  more: Partial<MadeUpApp> = {},
): MadeUpApp => {
  const id = `app_${organization === "org_gone" ? "gone" : "other"}-${String(number).padStart(3, "0")}`;
  return {
    id,
    organization,
    hosted: false,
    versions: [{ id: `dpl_${id}`, build: `bld_${id}` }],
    files: 1,
    ...more,
  };
};

export const apps: ReadonlyArray<MadeUpApp> = [
  ...Array.from({ length: 105 }, (_, number) => app("org_gone", number)),
  ...Array.from({ length: 25 }, (_, number) => app("org_gone", 200 + number, { hosted: true })),
  app("org_gone", 300, { versions: [] }),
  app("org_gone", 301, { files: manyFiles }),
  app("org_gone", 302, {
    versions: Array.from({ length: manyVersions }, (_, version) => ({
      id: `dpl_many_${version}`,
      build: `bld_many_${version}`,
    })),
  }),
  app("org_other", 0),
  app("org_other", 1, { versions: [{ id: "dpl_app_other-001", build: "bld_app_gone-001" }] }),
];
const copied = "app_gone-002";
const sharedBuild = "bld_app_gone-001";

const code = (id: string) => `code_${id}`;
const filesOf = ({ id, versions, files }: MadeUpApp) => [
  ...Array.from({ length: files }, (_, file) => `app-public/${code(id)}/${file}`),
  `app-source/${code(id)}/workspace.json`,
  ...versions.flatMap((version) => [
    `deployments/${version.id}/source.json`,
    `${version.build}/worker.json`,
  ]),
];

export type Trouble =
  | "none"
  | "every-tenth-call-fails"
  | "one-app-is-not-saved"
  | "one-database-runs"
  | "one-file-is-not-copied"
  | "one-host-is-slow"
  | "one-host-is-stuck"
  | "one-app-changes-owner"
  | "one-app-changes-owner-and-no-stop-is-saved"
  | "the-deletion-vanishes"
  | "the-last-step-fails";

export interface Erasure {
  readonly mode: OrganizationErase;
  readonly status: OrganizationRemovalRecord["status"];
  readonly trouble?: Trouble;
  readonly pausedAfter?: string;
  readonly thenMode?: OrganizationErase;
  readonly stoppedBefore?: boolean;
  readonly asked?: "directly" | "early by its owner" | "early without an owner" | "after its wait";
}

const world = ({ status, asked = "directly" }: Pick<Erasure, "status" | "asked">) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* migrateOrganizationRemovalStates;
    yield* sql`truncate hosted_organization_removal, member cascade`;
    yield* sql`insert into hosted_organization_removal
    (organization_id, instance_id, status, started_at, erase_at, finished_at)
    values ('org_gone', 'run', ${status},
      now() - ${asked === "after its wait" ? "14 days" : "1 day"}::interval,
      ${asked === "directly" && status !== "held" ? null : sql`now()`},
      ${status === "done" ? sql`now()` : null})`;
    if (asked === "early by its owner")
      yield* sql`insert into member (id, "organizationId", "userId", role)
      values ('member', 'org_gone', 'user', 'owner')`;
    yield* sql`truncate executor_apps, executor_deployments, executor_package_records cascade`;
    yield* sql`drop table if exists apps_host_deployments`;
    yield* sql`create table apps_host_deployments (app text not null)`;
    for (const made of apps) {
      const { id, organization, hosted, versions } = made;
      yield* sql`insert into executor_apps ${sql.insert({
        id,
        code: code(id),
        repository: null,
        owner: organizationOwner(OrganizationId.make(organization)),
        name: id,
        slug: id,
        active_deployment: null,
        copied_from:
          id === "app_other-000"
            ? JSON.stringify({ reference: `app:${copied}`, name: "Copy" })
            : null,
        created_at: new Date(0),
      })}`;
      if (hosted) yield* sql`insert into apps_host_deployments values (${id})`;
      for (const version of versions)
        yield* sql`insert into executor_deployments ${sql.insert({
          ...version,
          code: code(id),
          owner: organizationOwner(OrganizationId.make(organization)),
          requirements: "{}",
          created_at: new Date(0),
          source_commit: null,
          file_count: 1,
        })}`;
    }
    const databases = new Set(apps.map(({ id }) => id));
    const repositories = new Set(apps.map(({ id }) => code(id)));
    const files = new Set(apps.flatMap(filesOf));
    const held = new Set<string>();
    const records = new Map<string, string>();
    const hosts: Array<string> = [];
    return { sql, databases, repositories, files, held, records, hosts };
  });
type World = Effect.Success<ReturnType<typeof world>>;

const storesOf = (
  { databases, repositories, files, held, records }: World,
  fails: (key?: string) => boolean,
  runs: (id: string) => boolean,
) => {
  const call = <A>(store: ErasureStoreFailed["store"], work: () => A, key?: string) =>
    Effect.suspend(() =>
      fails(key) ? Effect.fail(new ErasureStoreFailed({ store })) : Effect.sync(work),
    );
  const listed = (keys: () => Iterable<string>) => (folder: string) =>
    call("files", () =>
      [...keys()]
        .filter((key) => key.startsWith(`${folder}/`))
        .map((key) => ({ key, bytes: 1, checksum: "sum" })),
    );
  const move =
    (from: Set<string>, to: Set<string>, how: "copy" | "take" = "take") =>
    (key: string, target: string) =>
      call(
        "files",
        () => {
          if (how === "take") from.delete(key);
          to.add(target);
        },
        key,
      );
  return ErasureStores.of({
    database: (id) => ({
      stored: call("database", () =>
        runs(id) ? { bytes: null, restorePoint: null } : { bytes: 1, restorePoint: `point-${id}` },
      ),
      erase: call("database", () => !runs(id) && (databases.delete(id) || true)),
      restore: (point) =>
        call("database", () => point === `point-${id}` && databases.add(id).has(id)),
    }),
    repository: (of) => ({
      stored: call("repository", () => repositories.has(of)),
      erase: call("repository", () => void repositories.delete(of)),
    }),
    files: { list: listed(() => files) },
    held: {
      list: listed(() => [...held, ...records.keys()]),
      remove: (keys) => call("files", () => keys.forEach((key) => records.delete(key))),
      copy: move(files, held, "copy"),
      take: move(files, held),
      copyBack: move(held, files, "copy"),
      giveBack: move(held, files),
      read: (key) => call("records", () => records.get(key) ?? null),
      write: (key, text) => call("records", () => void records.set(key, text), key),
      running: Effect.succeed(null),
      markRunning: () => Effect.succeed(true),
    },
  });
};

// external: the database answers in real time while the run waits on the test clock.
const untilDone = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const run = yield* Effect.forkChild(work);
    while (run.pollUnsafe() === undefined) {
      yield* TestClock.adjust("5 seconds");
      yield* Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 1)));
    }
    return yield* Fiber.await(run);
  });

const left = (made: World) => {
  const others = (keys: Iterable<string>) => [...keys].toSorted();
  return {
    databases: others(made.databases),
    repositories: others(made.repositories),
    files: others(made.files),
  };
};

const unreachable: Partial<Record<Trouble, string>> = {
  "one-app-is-not-saved": "organizations/org_gone/waiting/app_gone-003.json",
  "one-file-is-not-copied": "app-source/code_app_gone-003/workspace.json",
  "one-app-changes-owner-and-no-stop-is-saved": "brake/stop/",
};

const isUnreachable = (trouble: Trouble, key: string) => {
  const what = unreachable[trouble];
  return what?.endsWith("/") === true ? key.startsWith(what) : key === what;
};

export const erased = ({
  mode,
  status,
  trouble = "none",
  pausedAfter,
  thenMode = mode,
  stoppedBefore = false,
  asked: request,
}: Erasure) =>
  Effect.gen(function* () {
    const made = yield* world({ status, ...(request === undefined ? {} : { asked: request }) });
    const { sql } = made;
    let calls = 0;
    let troubled = true;
    const stores = storesOf(
      made,
      (key) =>
        troubled &&
        ((trouble === "every-tenth-call-fails" && (calls += 1) % 10 === 0) ||
          (key !== undefined && isUnreachable(trouble, key))),
      (id) => troubled && trouble === "one-database-runs" && id === "app_gone-003",
    );
    if (stoppedBefore) made.records.set("brake/stop/1", "{");
    let asked = 0;
    const executor = {
      apps: {
        list: () => Effect.succeed([]),
        remove: ({ app: id }: { readonly app: string }) =>
          Effect.gen(function* () {
            made.hosts.push(id);
            if (troubled && trouble === "one-host-is-stuck" && id === "app_gone-200")
              return { app: id, deleting: true };
            if (trouble === "one-host-is-slow" && id === "app_gone-200" && (asked += 1) < 3)
              return { app: id, deleting: true };
            yield* sql`delete from executor_apps where id = ${id}`;
            for (const key of made.files)
              if (key.startsWith(`app-public/${code(id)}/`)) made.files.delete(key);
            return { app: id };
          }),
      },
      owners: {
        remove: ({ owner }: { readonly owner: string }) =>
          Effect.gen(function* () {
            if (trouble.startsWith("one-app-changes-owner"))
              yield* sql`update executor_apps set owner = 'organization:org_other'
                where id = 'app_gone-003'`;
            yield* sql`delete from executor_apps where owner = ${owner}`;
            yield* sql`delete from executor_deployments where owner = ${owner}`;
          }),
      },
    };
    const steps: Array<string> = [];
    let choice = mode;
    const step: OrganizationRemovalStepRunner = (name, _retries, work) =>
      Effect.gen(function* () {
        steps.push(name);
        return yield* work;
      }).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            if (troubled && name === pausedAfter) choice = "paused";
          }),
        ),
        Effect.retry({ times: 5 }),
        Effect.mapError(() => new OrganizationRemovalFailed({ organization: gone, step: name })),
      );
    let current: Erasure["status"] = status;
    const removals = {
      read: (organization: OrganizationId) =>
        Effect.succeed(
          trouble === "the-deletion-vanishes" && steps.includes("clear-history")
            ? null
            : { organization, instance: "run", status: current, logo: null },
        ),
      clearHistory: () => Effect.succeed(null),
      deleteRecord: () => Effect.void,
      recordLogo: () => Effect.void,
      finish: () =>
        troubled && trouble === "the-last-step-fails"
          ? Effect.fail(new OrganizationRemovalUnavailable())
          : Effect.void,
    } as unknown as OrganizationRemovals["Service"];
    const appData = () =>
      organizationAppData({
        mode: choice,
        database: Effect.succeed(sql),
        removals,
        executor: Effect.succeed(executor as never),
        stores,
      });
    const lines: Array<unknown> = [];
    const log = Logger.layer([
      Logger.make(({ message }) => {
        const [text, details] = [message].flat();
        if (text === "Erase of a deleted organization") lines.push(details);
      }),
    ]);
    const run = untilDone(
      removeOrganizationDurably(gone, step).pipe(
        appData().tellingOutcome(gone),
        Effect.provideService(OrganizationAppData, {
          unlessPaused: (organization) => appData().unlessPaused(organization),
          remember: (organization) => appData().remember(organization),
          removeHosts: (organization, after) => appData().removeHosts(organization, after),
          erase: (organization, after) => appData().erase(organization, after),
        }),
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(HostedExecutor, Effect.succeed(executor as never)),
            Layer.succeed(OrganizationIcons, {} as OrganizationIcons["Service"]),
            Layer.succeed(OrganizationRemovals, removals),
            Layer.succeed(SessionAuthentication, {
              removeOrganization: () => Effect.succeed({ logo: null }),
            } as unknown as SessionAuthentication["Service"]),
          ),
        ),
        Effect.provide(log),
      ),
    );
    const first = yield* run;
    const failedAt = Exit.isFailure(first) ? steps.at(-1) : null;
    const afterFirst = left(made);
    const kept = yield* sql`select id from executor_apps where owner = ${organizationOwner(gone)}`;
    troubled = false;
    choice = thenMode;
    const again = Exit.isFailure(first) ? Exit.isSuccess(yield* run) : null;
    return {
      failedAt,
      afterFirst,
      stillListed: kept.length,
      again,
      steps,
      lines,
      stopped: yield* eraseBrake(stores.held).isOn,
      hosts: made.hosts,
      now: left(made),
      held: made.held.size,
      waiting: [...made.records.keys()].filter((key) => key.includes("/waiting/")).length,
      stop: eraseBrake(stores.held).pull("made up"),
      eraseAgain: (id: string, whileStill: Erasure["status"] = "done", organization = gone) =>
        Effect.gen(function* () {
          current = whileStill;
          const removed: Array<string> = [];
          const exit = yield* Effect.exit(
            eraseAppsAgain(
              { mode: "erase-again", organization, apps: [AppId.make(id)] },
              (_name, work) => work,
              appData(),
              {
                hosted: () => Effect.succeed(true),
                remove: (app) => Effect.sync(() => removed.push(app) > 1),
              },
            ),
          );
          return { erased: Exit.isSuccess(exit), hosts: removed.length, now: left(made) };
        }),
      giveBack: (ids: readonly [string, ...Array<string>]) =>
        Effect.gen(function* () {
          const asked: Array<string> = [];
          const answers = yield* giveBackApps(
            { mode: "give-back", organization: gone, apps: ids as never },
            (_name, work) =>
              work.pipe(
                Effect.provideService(ErasureStores, stores),
                Effect.provideService(SqlClient.SqlClient, sql),
              ),
            (id: AppId) =>
              Effect.sync(() => {
                asked.push(id);
                return id.startsWith("app_gone-2")
                  ? { ok: true, value: { left: asked.length % 2 === 0 } }
                  : { ok: false, error: { message: "No restore point of this app is kept." } };
              }),
          );
          return { answers, asked, now: left(made), held: made.held.size };
        }),
    };
  });

export const everything = {
  databases: apps.map(({ id }) => id).toSorted(),
  repositories: apps.map(({ id }) => code(id)).toSorted(),
  files: [...new Set(apps.flatMap(filesOf))].toSorted(),
};
const source = (id: string) => apps.filter((made) => made.id === id).flatMap(filesOf);
export const afterErasure = {
  databases: ["app_other-000", "app_other-001"],
  repositories: [code(copied), code("app_other-000"), code("app_other-001")].toSorted(),
  files: [
    ...new Set([
      ...source("app_other-000"),
      ...source("app_other-001"),
      ...source(copied),
      `${sharedBuild}/worker.json`,
    ]),
  ].toSorted(),
};
export const allOf = (id: string) => ({ repository: code(id), files: source(id) });
