import type { AppCodeId } from "@executor-js/sdk/core";
import { Array, Clock, Duration, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import {
  ErasureAlreadyRunning,
  ErasureListId,
  ErasureListUnknown,
  ErasureStoreFailed,
  ErasureStores,
  InspectedApp,
  type ErasureInput,
  type ErasureItem,
  type ErasureMode,
  type ErasureRefusal,
  type ErasureReport,
  type ErasureResult,
  type FoundData,
} from "../contracts/app-erasure.ts";

const waitAfterDeletion = Duration.toMillis("14 days");
export const erasureStepTimeout = "10 minutes";
const quietBeforeTakeover = Duration.toMillis("15 minutes");
const nobody = "nobody";
const keysPerDelete = 1_000;

const References = Schema.Struct({
  present: Schema.Boolean,
  used: Schema.Boolean,
  copied: Schema.Boolean,
  published: Schema.Boolean,
  shared: Schema.Boolean,
  removing: Schema.Boolean,
});
const Saved = Schema.Struct({ id: Schema.String, build: Schema.String, at: Schema.Number });

const refusal = (
  item: ErasureItem,
): Effect.Effect<ErasureRefusal | null, ErasureStoreFailed, SqlClient.SqlClient> =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { app, code, versions, deletedAt } = item;
    const now = yield* Clock.currentTimeMillis;
    if (now - deletedAt < waitAfterDeletion) return "deleted-too-recently";
    const [found] = yield* sql`select
        exists (select 1 from executor_apps
          where id = ${app} or code = ${code} or repository = ${code}) as present,
        (exists (select 1 from executor_webhooks where app = ${app})
          or exists (select 1 from executor_webhook_sources where app = ${app})
          or exists (select 1 from executor_event_subscriptions where app = ${app})
          or exists (select 1 from executor_events where app = ${app})
          or exists (select 1 from executor_schedules where app = ${app})
          or exists (select 1 from executor_scheduled_runs where app = ${app})
          or exists (select 1 from executor_workflow_runs where app = ${app})
          or exists (select 1 from executor_account_checks where app = ${app})
          or exists (select 1 from executor_account_connections request
            left join hosted_connection_access access on access.connection_id = request.id
            where request.expires_at > ${new Date(now)}
              and ${app} in (request.target ->> 'app', access.target ->> 'app'))
          or exists (select 1 from executor_tool_search_listings where app = ${app})
          or exists (select 1 from hosted_app_account_links where app = ${app})
          or exists (select 1 from hosted_app_groups where app_id = ${app})
          or exists (select 1 from executor_deployments version
            join hosted_tool_calls call
              on version.owner = 'organization:' || call.organization_id
              and call.app_id = ${app} and call.started_at > ${new Date(deletedAt)}
            where version.code = ${code})) as used,
        exists (select 1 from executor_apps
          where strpos(copied_from::text, ${app}) > 0) as copied,
        exists (select 1 from executor_package_records where app_id = ${app}) as published,
        exists (select 1 from executor_deployments
          where code <> ${code} and ${sql.in("build", Array.dedupe(versions.map((version) => version.build)))}) as shared,
        exists (select 1 from executor_deployments version
          join hosted_organization_removal removal
            on version.owner = 'organization:' || removal.organization_id
          where version.code = ${code} and removal.status <> 'done') as removing`.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.Tuple([References]))),
    );
    if (found.present) return "app-exists";
    if (found.used) return "app-in-use";
    if (found.copied) return "copied-by-another-app";
    if (found.published) return "published";
    if (found.shared) return "build-shared";
    if (found.removing) return "organization-removal-unfinished";
    const saved = yield* sql`select id, build,
        (extract(epoch from created_at) * 1000)::float8 as at
      from executor_deployments where code = ${code}`.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Saved))),
    );
    const listed = new Map<string, string>(versions.map(({ id, build }) => [id, build]));
    const unchanged =
      saved.length === listed.size &&
      saved.every(({ id, build, at }) => listed.get(id) === build && at <= deletedAt);
    return unchanged ? null : "versions-changed";
  }).pipe(Effect.mapError(() => new ErasureStoreFailed({ store: "records" })));

const foldersOf = ({ code, versions }: ErasureItem) => [
  `app-public/${code}`,
  `app-source/${code}`,
  ...versions.map(({ id }) => `deployments/${id}`),
  ...Array.dedupe(versions.map(({ build }) => build)),
];
const heldFolder = (code: AppCodeId) => `files/${code}`;
const restorePointKey = (code: AppCodeId) => `restore-points/${code}`;
const listKey = (list: ErasureListId) => `lists/${list}.json`;

const sha256 = (text: string) =>
  Effect.map(
    Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))),
    (digest) => Buffer.from(digest).toString("hex"),
  );

const SavedList = Schema.fromJsonString(Schema.NonEmptyArray(InspectedApp));

type Erasing = ErasureStores | SqlClient.SqlClient;

export type ErasureStep<R> = <A>(
  name: string,
  work: Effect.Effect<A, ErasureStoreFailed, Erasing>,
) => Effect.Effect<A, ErasureStoreFailed, R>;

const filesOf = (item: ErasureItem) =>
  Effect.gen(function* () {
    const { files, held } = yield* ErasureStores;
    const stored = yield* Effect.forEach(foldersOf(item), files.list);
    return { stored: stored.flat(), held: yield* held.list(heldFolder(item.code)) };
  });

const measure = (item: ErasureItem) =>
  Effect.gen(function* () {
    const stores = yield* ErasureStores;
    const { stored, held } = yield* filesOf(item);
    const prefix = `${heldFolder(item.code)}/`;
    const wherever = [
      ...stored,
      ...held.map((file) => ({ ...file, key: file.key.slice(prefix.length) })),
    ];
    const distinct = new Map(
      wherever.map((file) => [`${file.key} ${file.bytes} ${file.checksum}`, file.bytes]),
    );
    return {
      repository: yield* stores.repository(item.code).stored,
      files: {
        count: distinct.size,
        bytes: [...distinct.values()].reduce((sum, bytes) => sum + bytes, 0),
        digest: yield* sha256([...distinct.keys()].toSorted().join("\n")),
      },
    };
  });

const inspect = (item: ErasureItem) =>
  Effect.gen(function* () {
    const stores = yield* ErasureStores;
    const reason = yield* refusal(item);
    if (reason !== null) return { kept: reason, found: null };
    const { bytes } = yield* stores.database(item.app).stored;
    if (bytes === null) return { kept: "database-running" as const, found: null };
    const found: FoundData = { databaseBytes: bytes, ...(yield* measure(item)) };
    return { kept: null, found };
  });

const saveList = (inspected: ReadonlyArray<InspectedApp>) =>
  Effect.gen(function* () {
    const { held } = yield* ErasureStores;
    if (!Array.isReadonlyArrayNonEmpty(inspected)) return null;
    const text = yield* Schema.encodeEffect(SavedList)(inspected).pipe(Effect.orDie);
    const list = ErasureListId.make(yield* sha256(text));
    yield* held.write(listKey(list), text);
    return list;
  });

const readList = (list: ErasureListId) =>
  Effect.gen(function* () {
    const { held } = yield* ErasureStores;
    const text = yield* held.read(listKey(list));
    if (text === null) return null;
    return yield* Schema.decodeUnknownEffect(SavedList)(text).pipe(
      Effect.mapError(() => new ErasureStoreFailed({ store: "records" })),
    );
  });

const sameAsInspected = ({ item, found }: InspectedApp) =>
  Effect.map(
    measure(item),
    ({ repository, files }) =>
      repository === found.repository && files.digest === found.files.digest,
  );

const emptyDatabaseBytes = 4_096;

const begin = (inspected: InspectedApp, mode: "hold" | "erase") =>
  Effect.gen(function* () {
    const stores = yield* ErasureStores;
    const { item } = inspected;
    const reason = yield* refusal(item);
    if (reason !== null) return reason;
    const { bytes, restorePoint } = yield* stores.database(item.app).stored;
    if (bytes === null) return "database-running" as const;
    const key = restorePointKey(item.code);
    const held = (yield* stores.held.read(key)) !== null;
    const sameDatabase =
      bytes === inspected.found.databaseBytes || (held && bytes <= emptyDatabaseBytes);
    if (!sameDatabase || !(yield* sameAsInspected(inspected))) return "data-changed" as const;
    if (mode === "erase") {
      const { stored } = yield* filesOf(item);
      const allHeld = held && bytes <= emptyDatabaseBytes && stored.length === 0;
      return allHeld ? null : ("not-held" as const);
    }
    if (held) return null;
    if (restorePoint === null) return "no-restore-point" as const;
    yield* stores.held.write(key, restorePoint);
    return null;
  });

const checked = (
  item: ErasureItem,
  work: (
    stores: ErasureStores["Service"],
  ) => Effect.Effect<ErasureRefusal | null, ErasureStoreFailed, ErasureStores>,
) =>
  Effect.gen(function* () {
    const reason = yield* refusal(item);
    return reason === null ? yield* work(yield* ErasureStores) : reason;
  });

const eraseDatabase = (item: ErasureItem) =>
  checked(item, (stores) =>
    Effect.map(stores.database(item.app).erase, (erased) => (erased ? null : "database-running")),
  );

const holdFiles = (item: ErasureItem) =>
  checked(item, ({ held }) =>
    Effect.gen(function* () {
      const { stored } = yield* filesOf(item);
      yield* Effect.forEach(stored, ({ key }) => held.take(key, `${heldFolder(item.code)}/${key}`));
      return null;
    }),
  );

const eraseHeldFiles = (item: ErasureItem) =>
  checked(item, ({ held }) =>
    Effect.gen(function* () {
      const found = yield* filesOf(item);
      if (found.stored.length > 0) return "data-changed" as const;
      yield* held.remove(found.held.map(({ key }) => key));
      const left = yield* held.list(heldFolder(item.code));
      return left.length > 0 ? yield* new ErasureStoreFailed({ store: "files" }) : null;
    }),
  );

const eraseRepository = (item: ErasureItem) =>
  checked(item, (stores) => Effect.as(stores.repository(item.code).erase, null));

const eraseApp = <R>(inspected: InspectedApp, mode: "hold" | "erase", step: ErasureStep<R>) =>
  Effect.gen(function* () {
    const { item, found } = inspected;
    const ended = (kept: ErasureRefusal | null): ErasureResult => ({
      app: item.app,
      done: kept === null ? mode : null,
      kept,
      found,
    });
    const steps = [
      ["begin", begin(inspected, mode)],
      ...(mode === "hold"
        ? ([
            ["database", eraseDatabase(item)],
            ["files", holdFiles(item)],
          ] as const)
        : ([
            ["files", eraseHeldFiles(item)],
            ["repository", eraseRepository(item)],
          ] as const)),
    ] as const;
    for (const [name, work] of steps) {
      const reason = yield* step(`${name} ${item.app}`, work);
      if (reason !== null) return ended(reason);
    }
    return ended(null);
  });

const restoreApp = <R>(inspected: InspectedApp, step: ErasureStep<R>) =>
  Effect.gen(function* () {
    const { item, found } = inspected;
    const folder = heldFolder(item.code);
    const kept = yield* step(
      `restore ${item.app}`,
      Effect.gen(function* () {
        const { database, held } = yield* ErasureStores;
        const restorePoint = yield* held.read(restorePointKey(item.code));
        if (restorePoint === null) return "no-restore-point" as const;
        if (!(yield* sameAsInspected(inspected))) return "data-changed" as const;
        if (!(yield* database(item.app).restore(restorePoint))) return "database-running" as const;
        for (const { key } of yield* held.list(folder))
          yield* held.giveBack(key, key.slice(folder.length + 1));
        yield* held.remove([restorePointKey(item.code)]);
        return null;
      }),
    );
    return {
      app: item.app,
      done: kept === null ? "restore" : null,
      kept,
      found,
    } satisfies ErasureResult;
  });

const change = <R>(
  inspected: InspectedApp,
  mode: Exclude<ErasureMode, "inspect">,
  step: ErasureStep<R>,
) => (mode === "restore" ? restoreApp(inspected, step) : eraseApp(inspected, mode, step));

const claim = (run: string) =>
  Effect.gen(function* () {
    const { held } = yield* ErasureStores;
    const current = yield* held.running;
    const now = yield* Clock.currentTimeMillis;
    const free = current === null || current.run === nobody || current.run === run;
    const taken = !free && now - current.at < quietBeforeTakeover;
    return taken ? false : yield* held.markRunning(run, current);
  });

const onlyWhileRunning =
  (run: string) =>
  (stores: ErasureStores["Service"]): ErasureStores["Service"] => {
    const whileRunning = <A>(change: Effect.Effect<A, ErasureStoreFailed>) =>
      Effect.flatMap(stores.held.running, (current) =>
        current?.run === run ? change : Effect.fail(new ErasureStoreFailed({ store: "records" })),
      );
    return {
      ...stores,
      database: (app) => {
        const database = stores.database(app);
        return {
          stored: database.stored,
          erase: whileRunning(database.erase),
          restore: (restorePoint) => whileRunning(database.restore(restorePoint)),
        };
      },
      repository: (code) => {
        const repository = stores.repository(code);
        return { stored: repository.stored, erase: whileRunning(repository.erase) };
      },
      held: {
        ...stores.held,
        take: (key, to) => whileRunning(stores.held.take(key, to)),
        giveBack: (key, to) => whileRunning(stores.held.giveBack(key, to)),
        remove: (keys) =>
          Effect.forEach(
            Array.chunksOf(keys, keysPerDelete),
            (some) => whileRunning(stores.held.remove(some)),
            { discard: true },
          ),
        write: (key, text) => whileRunning(stores.held.write(key, text)),
      },
    };
  };

const oneRunAtATime =
  <R>(run: string, step: ErasureStep<R>): ErasureStep<R> =>
  (name, work) =>
    step(
      name,
      Effect.flatMap(claim(run), (claimed) =>
        claimed
          ? Effect.updateService(work, ErasureStores, onlyWhileRunning(run))
          : Effect.fail(new ErasureStoreFailed({ store: "records" })),
      ),
    );

const release = (run: string) =>
  Effect.gen(function* () {
    const { held } = yield* ErasureStores;
    const current = yield* held.running;
    if (current?.run === run) yield* held.markRunning(nobody, current);
  });

const changeList = <R>(
  { mode, list }: Exclude<ErasureInput, { mode: "inspect" }>,
  step: ErasureStep<R>,
) =>
  Effect.gen(function* () {
    const inspected = yield* step("read list", readList(list));
    if (inspected === null) return yield* new ErasureListUnknown({ list });
    const run = yield* step(
      "name run",
      Effect.sync(() => crypto.randomUUID()),
    );
    if (!(yield* step("claim", claim(run)))) return yield* new ErasureAlreadyRunning();
    const results = yield* Effect.forEach(inspected, (each) =>
      change(each, mode, oneRunAtATime(run, step)),
    );
    yield* step("release", release(run)).pipe(Effect.ignore);
    return { list, results };
  });

export const eraseApps = <R>(
  input: ErasureInput,
  step: ErasureStep<R>,
): Effect.Effect<
  ErasureReport,
  ErasureStoreFailed | ErasureListUnknown | ErasureAlreadyRunning,
  R
> =>
  Effect.gen(function* () {
    if (input.mode !== "inspect") return yield* changeList(input, step);
    const looked = yield* Effect.forEach(input.items, (item) =>
      Effect.map(step(`inspect ${item.app}`, inspect(item)), (seen) => ({ item, ...seen })),
    );
    const list = yield* step(
      "save list",
      saveList(looked.flatMap(({ item, found }) => (found === null ? [] : [{ item, found }]))),
    );
    return {
      list,
      results: looked.map(({ item, kept, found }) => ({
        app: item.app,
        done: kept === null ? "inspect" : null,
        kept,
        found,
      })),
    };
  });
