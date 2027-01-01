import { migratePackageRepository } from "../../../../packages/app-atproto/src/implementation/sql-repository.ts";
import {
  backgroundDatabase,
  openBackgroundStorage,
} from "../../../../packages/sdk/testing/background-apps.ts";
import { migrateAppAccountLinks } from "../../server/src/implementation/app-account-schema.ts";
import { migrateGroups } from "../../server/src/implementation/group-schema.ts";
import { migrateOrganizationRemovals } from "../../server/src/implementation/organization-removal-schema.ts";
import { migratePersonalAccounts } from "../../server/src/implementation/personal-account-schema.ts";
import { migrateResourceAccess } from "../../server/src/implementation/resource-schema.ts";
import { migrateToolCallLog } from "../../server/src/implementation/tool-call-log-migration.ts";
import { AppCodeId, AppId, BuildId, VersionId } from "@executor-js/sdk/core";
import { Clock, Duration, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import {
  ErasureStoreFailed,
  ErasureStores,
  type ErasureInput,
  type ErasureItem,
  type ErasureListId,
  type ErasureMode,
  type RunningMark,
} from "../src/contracts/app-erasure.ts";
import { eraseApps, type ErasureStep } from "../src/implementation/app-erasure.ts";

const now = Date.UTC(2026, 11, 1);
const daysAgo = (days: number) => now - Duration.toMillis(Duration.days(days));
const names = ["listed", "unlisted", "live"] as const;
type Name = (typeof names)[number];
const ids = (name: Name) => ({
  app: AppId.make(`app_${name}`),
  code: AppCodeId.make(`code_${name}`),
  version: VersionId.make(`dpl_${name}`),
  build: BuildId.make(`bld_${name}`),
});
const filesOf = (name: Name) => {
  const { code, version, build } = ids(name);
  return [
    `app-public/${code}/logo`,
    `app-source/${code}/workspace.json`,
    `deployments/${version}/source.json`,
    `${build}/worker.json`,
    `${build}/site/index.html`,
  ];
};
const fileBytes = 10;

export const situations = [
  "gone",
  "app-exists",
  "app-in-use",
  "called-since",
  "account-being-added",
  "account-was-being-added",
  "copied-by-another-app",
  "published",
  "build-shared",
  "organization-removal-unfinished",
  "versions-changed",
  "deleted-too-recently",
  "database-running",
] as const;
export type Situation = (typeof situations)[number];

const save = (name: Name, build = ids(name).build, version: string = ids(name).version) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into executor_deployments ${sql.insert({
      id: version,
      code: ids(name).code,
      owner: `organization:org_${name}`,
      build,
      requirements: "{}",
      created_at: new Date(daysAgo(60)),
      source_commit: null,
      file_count: 1,
    })}`;
  });
const present = (name: Name, copiedFrom: string | null = null) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into executor_apps ${sql.insert({
      id: ids(name).app,
      code: ids(name).code,
      repository: null,
      owner: `organization:org_${name}`,
      name,
      slug: name,
      active_deployment: null,
      copied_from: copiedFrom,
      created_at: new Date(daysAgo(60)),
    })}`;
  });

const arrange = (situation: Situation) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { app, code } = ids("listed");
    if (situation === "app-exists") yield* present("listed");
    if (situation === "app-in-use")
      yield* sql`insert into executor_events ${sql.insert({
        id: "evt",
        app,
        name: "changed",
        event_id: "1",
        account: null,
        accounts: "{}",
        occurred_at: new Date(now),
        encrypted: new Uint8Array(),
        created_at: new Date(now),
      })}`;
    if (situation === "account-being-added" || situation === "account-was-being-added")
      yield* sql`insert into executor_account_connections ${sql.insert({
        id: "request",
        owner: "organization:org_listed",
        provider: "prv",
        state: JSON.stringify({ status: "pending" }),
        revision: "1",
        created_at: new Date(daysAgo(15)),
        expires_at: new Date(situation === "account-being-added" ? now + 1 : now),
        target: JSON.stringify({ app, requirement: "account", name: "Listed" }),
      })}`;
    if (situation === "called-since")
      yield* sql`insert into hosted_tool_calls ${sql.insert({
        id: "call",
        organization_id: "org_listed",
        app_id: app,
        app_name: "Listed",
        tool: "count",
        source: "agent",
        status: "succeeded",
        started_at: new Date(daysAgo(14)),
      })}`;
    if (situation === "copied-by-another-app")
      yield* sql`update executor_apps set copied_from = ${JSON.stringify({ reference: `https://executor.example/apps/${app}`, name: "Notes", commit: null })}`;
    if (situation === "published")
      yield* sql`insert into executor_package_records ${sql.insert({
        did: "did:web:example",
        collection: "package",
        rkey: "notes",
        cid: "cid",
        record: new Uint8Array(),
        visibility: "public",
        owner: "organization:org_listed",
        app_id: app,
      })}`;
    if (situation === "build-shared") yield* save("live", ids("listed").build, "dpl_shared");
    if (situation === "organization-removal-unfinished")
      yield* sql`insert into hosted_organization_removal (organization_id, instance_id)
        values ('org_listed', 'org_listed')`;
    if (situation === "versions-changed") yield* save("listed", ids("listed").build, "dpl_later");
    return code;
  });

const world = (situation: Situation) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(now);
    const sql = yield* SqlClient.SqlClient;
    yield* sql`truncate executor_apps, executor_deployments, executor_events, executor_account_connections,
      executor_package_records, hosted_organization_removal, hosted_tool_calls cascade`;
    for (const name of names) yield* save(name);
    yield* present("live");
    yield* arrange(situation);
    const databases = new Map<string, number>(names.map((name) => [ids(name).app, 8_192]));
    const history: Array<number> = [];
    const repositories = new Set<string>(names.map((name) => ids(name).code));
    const files = new Map<string, string>(
      names.flatMap(filesOf).map((key): [string, string] => [key, "as inspected"]),
    );
    const held = new Map<string, string>();
    const records = new Map<string, string>();
    let mark: RunningMark | null = null;
    const marked = (run: string) => {
      mark = { run, at: now, tag: run };
    };
    const running = situation === "database-running";
    let takes = Number.POSITIVE_INFINITY;
    let keepsMoved = false;
    let overtakenAfter = Number.POSITIVE_INFINITY;
    const fileStore = (store: Map<string, string>) => ({
      list: (folder: string) =>
        Effect.sync(() =>
          [...store]
            .filter(([key]) => key.startsWith(`${folder}/`))
            .map(([key, checksum]) => ({ key, bytes: fileBytes, checksum })),
        ),
    });
    const move =
      (source: Map<string, string>, target: Map<string, string>) => (key: string, to: string) =>
        Effect.suspend(() => {
          target.set(to, source.get(key) ?? "missing");
          if (keepsMoved) {
            keepsMoved = false;
            return Effect.fail(new ErasureStoreFailed({ store: "files" }));
          }
          source.delete(key);
          overtakenAfter -= 1;
          if (overtakenAfter === 0) marked("another");
          return Effect.void;
        });
    const stores = ErasureStores.of({
      database: (app) => ({
        stored: Effect.sync(() => ({
          bytes: running ? null : (databases.get(app) ?? 0),
          restorePoint: String(history.push(databases.get(app) ?? 0) - 1),
        })),
        erase: Effect.sync(() => !running && (databases.delete(app) || true)),
        restore: (restorePoint) =>
          Effect.sync(() => {
            const bytes = history[Number(restorePoint)] ?? 0;
            if (bytes > 0) databases.set(app, bytes);
            return true;
          }),
      }),
      repository: (code) => ({
        stored: Effect.sync(() => repositories.has(code)),
        erase: Effect.sync(() => void repositories.delete(code)),
      }),
      files: fileStore(files),
      held: {
        ...fileStore(held),
        remove: (keys) =>
          Effect.sync(() =>
            keys.forEach((key) => {
              held.delete(key);
              records.delete(key);
            }),
          ),
        copyBack: () => Effect.fail(new ErasureStoreFailed({ store: "files" })),
        copy: () => Effect.fail(new ErasureStoreFailed({ store: "files" })),
        take: (key, to) =>
          Effect.suspend(() =>
            (takes -= 1) < 0
              ? Effect.fail(new ErasureStoreFailed({ store: "files" }))
              : move(files, held)(key, to),
          ),
        giveBack: move(held, files),
        read: (key) => Effect.sync(() => records.get(key) ?? null),
        write: (key, text) => Effect.sync(() => void records.set(key, text)),
        running: Effect.sync(() => mark),
        markRunning: (run, replacing) =>
          Effect.map(Clock.currentTimeMillis, (at) => {
            if (mark?.tag !== replacing?.tag) return false;
            mark = { run, at, tag: run };
            return true;
          }),
      },
    });
    return {
      stores,
      change: {
        "file appears": () => void files.set(`${ids("listed").build}/late.js`, "new"),
        "file is replaced": () => void files.set(`${ids("listed").build}/worker.json`, "replaced"),
        "database grows": () => void databases.set(ids("listed").app, 16_384),
        "another run starts": () => marked("another"),
        "another run starts after two files": () => void (overtakenAfter = 2),
        "storage fails after two files": () => void (takes = 2),
        "storage fails between copy and delete": () => void (keepsMoved = true),
      },
      stored: () => ({
        databases: [...databases.keys()].toSorted(),
        repositories: [...repositories].toSorted(),
        files: [...files.keys()].toSorted(),
        held: [...held.keys()].toSorted(),
      }),
    };
  });

const listed = (situation: Situation): ErasureItem => {
  const { app, code, version, build } = ids("listed");
  return {
    app,
    code,
    versions: [{ id: version, build }],
    deletedAt: daysAgo(situation === "deleted-too-recently" ? 13 : 15),
  };
};

export const storedFor = (kept: ReadonlyArray<Name>) => ({
  databases: kept.map((name) => ids(name).app).toSorted(),
  repositories: kept.map((name) => ids(name).code).toSorted(),
  files: kept.flatMap(filesOf).toSorted(),
  held: new Array<string>(),
});
export const heldFiles = filesOf("listed")
  .map((key) => `files/code_listed/${key}`)
  .toSorted();

export type Change =
  | "app returns"
  | "file appears"
  | "file is replaced"
  | "database grows"
  | "another run starts"
  | "another run starts after two files"
  | "storage fails after two files"
  | "storage fails between copy and delete";

const isWait = (mode: ErasureMode | Wait): mode is Wait => mode.endsWith(" minutes");
export type Wait = `${number} minutes`;

export const erasing = (
  situation: Situation,
  modes: ReadonlyArray<ErasureMode | Wait>,
  change?: { readonly after: string; readonly to: Change },
) =>
  Effect.gen(function* () {
    const { stores, stored, change: changes } = yield* world(situation);
    const sql = yield* SqlClient.SqlClient;
    const step: ErasureStep<never> = (name, work) =>
      work.pipe(
        Effect.tap(() => {
          if (name !== change?.after) return Effect.void;
          return change.to === "app returns"
            ? Effect.orDie(present("listed"))
            : Effect.sync(changes[change.to]);
        }),
        Effect.provideService(ErasureStores, stores),
        Effect.provideService(SqlClient.SqlClient, sql),
      );
    let list = "0".repeat(64) as ErasureListId;
    const input = (mode: ErasureMode): ErasureInput =>
      mode === "inspect" ? { mode, items: [listed(situation)] } : { mode, list };
    return yield* Effect.forEach(modes, (mode) =>
      Effect.gen(function* () {
        if (isWait(mode)) {
          yield* TestClock.adjust(mode);
          return { waited: mode, stored: stored() };
        }
        return yield* Effect.match(eraseApps(input(mode), step), {
          onSuccess: (report) => {
            if (report.list !== null) list = report.list;
            const [result] = report.results;
            return { done: result?.done, kept: result?.kept, stored: stored() };
          },
          onFailure: (error) => ({ failed: error._tag, stored: stored() }),
        });
      }),
    );
  });

export const erasureDatabase = Layer.effectDiscard(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`create table organization (id text primary key)`;
    yield* sql`create table "user" (id text primary key)`;
    yield* sql`create table member (id text primary key, "organizationId" text not null,
    "userId" text not null, role text not null, "createdAt" timestamptz default now())`;
    yield* sql`insert into organization values ('org_listed')`;
    yield* openBackgroundStorage;
    yield* migrateOrganizationRemovals;
    yield* migratePackageRepository;
    yield* migrateGroups;
    yield* migrateResourceAccess;
    yield* migrateAppAccountLinks;
    yield* migratePersonalAccounts;
    yield* migrateToolCallLog;
  }),
).pipe(Layer.provideMerge(backgroundDatabase));
