import {
  OrganizationRemovals,
  organizationHoldPeriod,
  organizationOwner,
  type OrganizationAppData,
  OrganizationId,
} from "@executor-js/hosted-server";
import { AppCodeId, AppId, BuildId, VersionId, type Executor } from "@executor-js/sdk/core";
import { Array, Cause, Clock, Duration, Effect, Schedule, Schema, type Context } from "effect";
import { SqlClient } from "effect/sql";
import type { OrganizationErase } from "../contracts/organization-erase.ts";
import { ErasureStores, type ErasureStoreFailed } from "../contracts/app-erasure.ts";
import type { ErasureStep } from "./app-erasure.ts";
import { eraseBrake, usualErasesPerHour } from "./erase-brake.ts";

type AppData = NonNullable<Context.Service.Shape<typeof OrganizationAppData>>;

const RememberedApp = Schema.Struct({
  app: AppId,
  code: AppCodeId,
  versions: Schema.Array(Schema.Struct({ id: VersionId, build: BuildId })),
});
type RememberedApp = typeof RememberedApp.Type;
const SavedApp = Schema.fromJsonString(RememberedApp);
const RememberedApps = Schema.Array(RememberedApp);
const AppIds = Schema.Array(Schema.Struct({ id: AppId }));
const HostedApps = Schema.Array(Schema.Struct({ id: AppId, code: AppCodeId }));
const Builds = Schema.Array(Schema.Struct({ build: BuildId }));
const Exists = Schema.Tuple([Schema.Struct({ found: Schema.Boolean })]);
const Uses = Schema.Tuple([Schema.Struct({ present: Schema.Boolean, shared: Schema.Boolean })]);
const Request = Schema.Tuple([Schema.Struct({ request: Schema.String })]);
const Remembered = Schema.fromJsonString(
  Schema.Struct({ request: Schema.String, apps: Schema.Int, finished: Schema.Boolean }),
);

export class OrganizationErasePaused extends Schema.TaggedError<OrganizationErasePaused>()(
  "OrganizationErasePaused",
  { organization: Schema.String },
) {}

export class OrganizationNotErased extends Schema.TaggedError<OrganizationNotErased>()(
  "OrganizationNotErased",
  { organization: Schema.String, app: Schema.optionalKey(Schema.String), reason: Schema.String },
) {}

const turn = Duration.toMillis("4 minutes");
const appsPerTurn = 20;
const filesPerTurn = 1_500;
const appsAtOnce = 4;
const versionsAtOnce = 20;
const filesAtOnce = 10;

const folderOf = (organization: OrganizationId) => `organizations/${organization}`;
const remembered = (organization: OrganizationId) => `${folderOf(organization)}/remembered`;
const waitingFolder = (organization: OrganizationId) => `${folderOf(organization)}/waiting`;
const heldApp = (organization: OrganizationId, app: AppId) =>
  `${folderOf(organization)}/apps/${app}`;

type Stores = Pick<ErasureStores["Service"], "database" | "repository" | "files" | "held">;

const again = { schedule: Schedule.exponential("250 millis"), times: 4 };

// external: a turn makes hundreds of calls, so one that fails is tried again by itself instead of starting the turn over.
const patient = (stores: Stores): Stores => ({
  database: (app) => {
    const { stored, erase, restore } = stores.database(app);
    return {
      stored: Effect.retry(stored, again),
      erase: Effect.retry(erase, again),
      restore: (point) => Effect.retry(restore(point), again),
    };
  },
  repository: (code) => {
    const { stored, erase } = stores.repository(code);
    return { stored: Effect.retry(stored, again), erase: Effect.retry(erase, again) };
  },
  files: { list: (folder) => Effect.retry(stores.files.list(folder), again) },
  held: {
    ...stores.held,
    list: (folder) => Effect.retry(stores.held.list(folder), again),
    remove: (keys) => Effect.retry(stores.held.remove(keys), again),
    copy: (key, target) => Effect.retry(stores.held.copy(key, target), again),
    copyBack: (key, target) => Effect.retry(stores.held.copyBack(key, target), again),
    take: (key, target) => Effect.retry(stores.held.take(key, target), again),
    read: (key) => Effect.retry(stores.held.read(key), again),
    write: (key, text) => Effect.retry(stores.held.write(key, text), again),
  },
});

const save = (app: RememberedApp) => Schema.encodeEffect(SavedApp)(app).pipe(Effect.orDie);

export const organizationAppData = (options: {
  readonly mode: OrganizationErase;
  readonly database: Effect.Effect<SqlClient.SqlClient, unknown>;
  readonly removals: OrganizationRemovals["Service"];
  readonly executor: Effect.Effect<Pick<Executor, "apps">, unknown>;
  readonly stores: Stores;
}) => {
  const { mode } = options;
  const stores = patient(options.stores);
  const { held } = stores;
  const brake = eraseBrake(held);

  const unlessBraked = (organization: OrganizationId) =>
    Effect.gen(function* () {
      if (mode === "paused" || (yield* brake.isOn))
        return yield* new OrganizationErasePaused({ organization });
    });

  const unlessPaused: AppData["unlessPaused"] = (organization) =>
    mode === "records" ? Effect.void : unlessBraked(organization);

  const notDeleted = (organization: OrganizationId, app: AppId) =>
    Effect.gen(function* () {
      yield* brake.pull(`${app} does not belong to an organization that is being erased`);
      return yield* new OrganizationNotErased({
        organization,
        app,
        reason: "its organization is not deleted",
      });
    });

  const removalOf = (organization: OrganizationId) =>
    Effect.gen(function* () {
      const record = yield* options.removals.read(organization);
      if (record === null && mode !== "records")
        yield* brake.pull(`organization ${organization} is not deleted`);
      if (record?.status !== "erasing" && record?.status !== "running")
        return yield* new OrganizationNotErased({
          organization,
          reason: "its removal has not started",
        });
      return record;
    });
  const whileErased = (organization: OrganizationId) =>
    Effect.andThen(unlessBraked(organization), removalOf(organization));

  const recall = (organization: OrganizationId) =>
    Effect.gen(function* () {
      const text = yield* held.read(remembered(organization));
      if (text === null) return null;
      return yield* Schema.decodeUnknownEffect(Remembered)(text).pipe(
        Effect.orElseSucceed(() => null),
      );
    });
  const keepInMind = (organization: OrganizationId, known: typeof Remembered.Type) =>
    Effect.flatMap(Schema.encodeEffect(Remembered)(known).pipe(Effect.orDie), (text) =>
      held.write(remembered(organization), text),
    );

  const logged =
    (organization: OrganizationId, app: AppId | undefined, message: string) =>
    <A, E, R>(work: Effect.Effect<A, E, R>, otherwise: A) =>
      work.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterrupts(cause)
            ? Effect.interrupt
            : Effect.as(Effect.logWarning(message, cause, { organization, app }), otherwise),
        ),
      );

  const remember: AppData["remember"] = (organization) =>
    Effect.gen(function* () {
      // external: a run sleeps after its last step, so one that began on an older version meets this step when its removal is done.
      if ((yield* options.removals.read(organization))?.status === "done") return false;
      if (mode === "paused") return yield* new OrganizationErasePaused({ organization });
      const record = yield* removalOf(organization);
      const folder = waitingFolder(organization);
      const chosen = mode === "all" || (mode === "held" && record.status === "erasing");
      if (!chosen) return (yield* held.read(remembered(organization))) !== null;
      yield* unlessBraked(organization);
      const sql = yield* options.database;
      if (yield* brake.holdsBack(sql)) return yield* new OrganizationErasePaused({ organization });
      const [{ request }] = yield* sql`select case
          when erase_at is null then 'directly'
          when erase_at >= started_at
            + ${Duration.toMillis(organizationHoldPeriod)} * interval '1 millisecond' then 'after its wait'
          when exists (select 1 from member where member."organizationId" = organization_id
            and member.role = 'owner') then 'early by its owner'
          else 'early without an owner' end as request
        from hosted_organization_removal where organization_id = ${organization}`.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Request)),
      );
      const apps = yield* sql`select app.id as app, app.code, coalesce(
          json_agg(json_build_object('id', version.id, 'build', version.build) order by version.id)
            filter (where version.id is not null), '[]') as versions
        from executor_apps app left join executor_deployments version on version.code = app.code
        where app.owner = ${organizationOwner(organization)}
        group by app.id, app.code`.pipe(Effect.flatMap(Schema.decodeUnknownEffect(RememberedApps)));
      yield* Effect.forEach(
        apps,
        (app) => Effect.flatMap(save(app), (text) => held.write(`${folder}/${app.app}.json`, text)),
        { concurrency: filesAtOnce, discard: true },
      );
      // external: a run that starts over finds fewer apps and no owner any more, so what the first one saw stays.
      const known = yield* recall(organization);
      if (known === null)
        yield* keepInMind(organization, { request, apps: apps.length, finished: false });
      return true;
    });

  const setAside = (
    folder: string,
    folders: ReadonlyArray<string>,
    room: { files: number; moved: number },
    how: "copy" | "take" = "take",
  ) =>
    Effect.gen(function* () {
      const found = (yield* Effect.forEach(folders, stores.files.list, {
        concurrency: filesAtOnce,
      })).flat();
      const copied = new Map(
        how === "take" || found.length === 0
          ? []
          : (yield* held.list(`${folder}/files`)).map(({ key, checksum }) => [key, checksum]),
      );
      const files = found.filter(
        ({ key, checksum }) => copied.get(`${folder}/files/${key}`) !== checksum,
      );
      const now = files.slice(0, Math.max(0, room.files));
      room.files -= now.length;
      yield* Effect.forEach(
        now,
        (file) =>
          Effect.andThen(
            held[how](file.key, `${folder}/files/${file.key}`),
            Effect.sync(() => {
              room.moved += 1;
            }),
          ),
        { concurrency: filesAtOnce, discard: true },
      );
      return now.length === files.length;
    });

  const removeHosts: AppData["removeHosts"] = (organization, after) =>
    Effect.gen(function* () {
      yield* whileErased(organization);
      const none = { after: null, left: 0, worked: false };
      const sql = yield* options.database;
      const [hosts] = yield* sql`select to_regclass('apps_host_deployments') is not null
        as found`.pipe(Effect.flatMap(Schema.decodeUnknownEffect(Exists)));
      if (!hosts.found) return none;
      const batch = yield* sql`select id, code from executor_apps
        where owner = ${organizationOwner(organization)} and id > ${after ?? ""}
          and exists (select 1 from apps_host_deployments where app = executor_apps.id)
        order by id limit ${appsPerTurn}`.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(HostedApps)),
      );
      const last = batch.at(-1);
      if (last === undefined) return none;
      const [foreign] = yield* sql`select id from executor_apps where ${sql.in(
        "id",
        batch.map(({ id }) => id),
      )} and not exists (select 1 from hosted_organization_removal removal
          where executor_apps.owner = 'organization:' || removal.organization_id
            and removal.status in ('erasing', 'running')) limit 1`.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(AppIds)),
      );
      if (foreign !== undefined) return yield* notDeleted(organization, foreign.id);
      const until = (yield* Clock.currentTimeMillis) + turn;
      const { apps } = yield* options.executor;
      const room = { files: filesPerTurn, moved: 0 };
      // external: removing an app releases its public files, so they are copied first and stay in place until then.
      const asked = yield* Effect.forEach(
        batch,
        ({ id, code }) =>
          logged(
            organization,
            id,
            "An app of a deleted organization could not be removed; it is tried again",
          )(
            Effect.gen(function* () {
              const folder = heldApp(organization, id);
              if (!(yield* setAside(folder, [`app-public/${code}`], room, "copy"))) return false;
              yield* apps.remove({ app: id });
              return true;
            }),
            false,
          ),
        { concurrency: appsAtOnce },
      );
      const remaining = Effect.gen(function* () {
        const rows = yield* sql`select id from executor_apps where ${sql.in(
          "id",
          batch.map(({ id }) => id),
        )}`.pipe(Effect.flatMap(Schema.decodeUnknownEffect(AppIds)));
        return new Set(rows.map(({ id }) => id));
      });
      const removing = batch.filter((_, index) => asked[index] === true);
      let still = yield* remaining;
      while (removing.some(({ id }) => still.has(id)) && (yield* Clock.currentTimeMillis) < until) {
        yield* Effect.sleep("5 seconds");
        still = yield* remaining;
      }
      const left = still.size;
      return {
        after: batch.length < appsPerTurn ? null : last.id,
        left,
        worked: left < batch.length || room.moved > 0,
      };
    });

  const eraseApp = (
    organization: OrganizationId,
    key: string,
    room: { files: number; moved: number },
  ) =>
    Effect.gen(function* () {
      const text = yield* held.read(key);
      if (text === null) return true;
      const item = yield* Schema.decodeUnknownEffect(SavedApp)(text);
      const { app, code } = item;
      const sql = yield* options.database;
      const [uses] = yield* sql`select
          exists (select 1 from executor_apps where id = ${app}) as present,
          (exists (select 1 from executor_apps where code = ${code} or repository = ${code})
            or exists (select 1 from executor_apps where strpos(copied_from::text, ${app}) > 0)
            or exists (select 1 from executor_package_records where app_id = ${app})) as shared`.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Uses)),
      );
      if (uses.present)
        return yield* new OrganizationNotErased({
          organization,
          app,
          reason: "the app still exists",
        });
      const folder = heldApp(organization, app);
      if ((yield* held.read(`${folder}/app.json`)) === null)
        yield* held.write(`${folder}/app.json`, text);
      const database = stores.database(app);
      if ((yield* held.read(`${folder}/restore-point`)) === null) {
        const { bytes, restorePoint } = yield* database.stored;
        if (bytes === null) return false;
        if (restorePoint === null)
          return yield* new OrganizationNotErased({
            organization,
            app,
            reason: "its database has no restore point",
          });
        yield* held.write(`${folder}/restore-point`, restorePoint);
      }
      if (!(yield* database.erase)) return false;
      if (uses.shared) {
        yield* Effect.logInfo("The source of a deleted app stays, because another app uses it", {
          organization,
          app,
        });
      } else {
        if (!(yield* setAside(folder, [`app-public/${code}`, `app-source/${code}`], room)))
          return false;
        let waiting = item.versions;
        while (Array.isReadonlyArrayNonEmpty(waiting)) {
          const some = waiting.slice(0, versionsAtOnce);
          const builds = Array.dedupe(some.map(({ build }) => build));
          const elsewhere = yield* sql`select distinct build from executor_deployments
            where ${sql.in("build", builds)} and code <> ${code}`.pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(Builds)),
            Effect.map((rows) => new Set(rows.map(({ build }) => build))),
          );
          const done = yield* setAside(
            folder,
            [
              ...some.map(({ id }) => `deployments/${id}`),
              ...builds.filter((build) => !elsewhere.has(build)),
            ],
            room,
          );
          if (!done) return false;
          waiting = waiting.slice(versionsAtOnce);
          yield* held.write(key, yield* save({ ...item, versions: waiting }));
        }
        yield* stores.repository(code).erase;
      }
      yield* held.remove([key]);
      return true;
    });

  const erase: AppData["erase"] = (organization, after) =>
    Effect.gen(function* () {
      yield* whileErased(organization);
      const keys = (yield* held.list(waitingFolder(organization)))
        .map(({ key }) => key)
        .filter((key) => after === null || key > after)
        .toSorted();
      if (Array.isReadonlyArrayNonEmpty(keys)) {
        const sql = yield* options.database;
        const [foreign] = yield* sql`select id from executor_apps where ${sql.in(
          "id",
          keys.map((key) => key.slice(waitingFolder(organization).length + 1, -".json".length)),
        )} and owner <> ${organizationOwner(organization)} limit 1`.pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(AppIds)),
        );
        if (foreign !== undefined) return yield* notDeleted(organization, foreign.id);
      }
      const until = (yield* Clock.currentTimeMillis) + turn;
      const room = { files: filesPerTurn, moved: 0 };
      let left = 0;
      let tried = 0;
      let last: string | null = null;
      for (const some of Array.chunksOf(keys, appsAtOnce)) {
        if (
          last !== null &&
          (tried >= appsPerTurn || room.files <= 0 || (yield* Clock.currentTimeMillis) > until)
        )
          return { after: last, left, worked: left < tried || room.moved > 0 };
        yield* unlessBraked(organization);
        const finished = yield* Effect.forEach(
          some,
          (key) =>
            logged(
              organization,
              undefined,
              "The data of a deleted app could not be erased; it is tried again",
            )(eraseApp(organization, key, room), false),
          { concurrency: appsAtOnce },
        );
        tried += some.length;
        left += finished.filter((done) => !done).length;
        last = some.at(-1) ?? null;
      }
      const worked = left < tried || room.moved > 0;
      if (!worked && left > 0) yield* Effect.sleep("1 minute");
      return { after: null, left, worked };
    });

  const told = (organization: OrganizationId, finished: boolean) =>
    Effect.gen(function* () {
      const known = yield* recall(organization);
      if (known === null || known.finished) return;
      const outcome = { ...known, finished };
      if (finished) yield* keepInMind(organization, outcome);
      yield* Effect.logInfo("Erase of a deleted organization", { organization, ...outcome });
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : Effect.logWarning("Whether an erase was finished is not known", cause, {
              organization,
            }),
      ),
    );
  const tellingOutcome =
    (organization: OrganizationId) =>
    <A, E, R>(removal: Effect.Effect<A, E, R>) =>
      removal.pipe(
        Effect.tapError(() => told(organization, false)),
        Effect.tap(() => told(organization, true)),
      );

  // external: what an operator gave back is erased again from the list that is kept with it.
  const mayEraseAgain = (organization: OrganizationId, app: AppId) =>
    Effect.gen(function* () {
      yield* unlessBraked(organization);
      const refused = (reason: string) => new OrganizationNotErased({ organization, app, reason });
      const record = yield* options.removals.read(organization);
      if (record?.status !== "done") return yield* refused("its organization is not erased yet");
      const text = yield* held.read(`${heldApp(organization, app)}/app.json`);
      if (text === null) return yield* refused("nothing of it is kept");
      const sql = yield* options.database;
      const [listed] = yield* sql`select exists (select 1 from executor_apps where id = ${app})
        as found`.pipe(Effect.flatMap(Schema.decodeUnknownEffect(Exists)));
      if (listed.found) return yield* refused("the app exists");
      return text;
    });
  const eraseAgain = (organization: OrganizationId, app: AppId) =>
    Effect.gen(function* () {
      const text = yield* mayEraseAgain(organization, app);
      const key = `${waitingFolder(organization)}/${app}.json`;
      if ((yield* held.read(key)) === null) yield* held.write(key, text);
      return yield* eraseApp(organization, key, { files: filesPerTurn, moved: 0 });
    });

  return { unlessPaused, remember, removeHosts, erase, tellingOutcome, mayEraseAgain, eraseAgain };
};

const someApps = {
  organization: OrganizationId,
  apps: Schema.NonEmptyArray(AppId).check(Schema.isMaxLength(20)),
};
export const GiveBackInput = Schema.Struct({ mode: Schema.Literal("give-back"), ...someApps });
export const EraseAgainInput = Schema.Struct({ mode: Schema.Literal("erase-again"), ...someApps });
export const ReleaseBrakeInput = Schema.Struct({
  mode: Schema.Literal("release-brake"),
  stop: Schema.Int,
  upTo: Schema.Int.check(Schema.isBetween({ minimum: usualErasesPerHour, maximum: 1_000 })),
});

const belongsTo = (organization: OrganizationId, app: AppId) =>
  Effect.gen(function* () {
    const { held } = yield* ErasureStores;
    return (
      (yield* held.read(`${heldApp(organization, app)}/app.json`)) !== null ||
      (yield* held.read(`${waitingFolder(organization)}/${app}.json`)) !== null
    );
  });

const giveBackApp = (organization: OrganizationId, app: AppId) =>
  Effect.gen(function* () {
    const { database, held } = yield* ErasureStores;
    const folder = heldApp(organization, app);
    const restorePoint = yield* held.read(`${folder}/restore-point`);
    const files = `${folder}/files`;
    const kept = yield* held.list(files);
    // external: the point is saved before anything of the database is erased, so without one it is still whole.
    if (restorePoint === null && kept.length === 0) return "nothing kept";
    if (restorePoint !== null && !(yield* database(app).restore(restorePoint)))
      return "database running";
    // external: a removal that is still under way may delete these files again, so what is held stays until its 30 days are over.
    yield* Effect.forEach(kept, ({ key }) => held.copyBack(key, key.slice(files.length + 1)), {
      concurrency: filesAtOnce,
      discard: true,
    });
    return "given back";
  });

export const giveBackApps = <R>(
  { organization, apps }: typeof GiveBackInput.Type,
  step: ErasureStep<R>,
  host: (
    app: AppId,
  ) => Effect.Effect<
    | { readonly ok: true; readonly value: { readonly left: boolean } }
    | { readonly ok: false; readonly error: { readonly message: string } },
    ErasureStoreFailed
  >,
) =>
  Effect.forEach(apps, (app) =>
    Effect.gen(function* () {
      if (!(yield* step(`known ${app}`, belongsTo(organization, app))))
        return { app, host: "nothing kept", data: "nothing kept" };
      let answer = yield* step(`host ${app}`, host(app));
      while (answer.ok && answer.value.left) answer = yield* step(`host ${app}`, host(app));
      return {
        app,
        host: answer.ok ? "given back" : answer.error.message,
        data: yield* step(`data ${app}`, giveBackApp(organization, app)),
      };
    }),
  );

export const eraseAppsAgain = <E, R>(
  { organization, apps }: typeof EraseAgainInput.Type,
  step: <A>(name: string, work: Effect.Effect<A, unknown>) => Effect.Effect<A, E, R>,
  data: Pick<ReturnType<typeof organizationAppData>, "mayEraseAgain" | "eraseAgain">,
  host: {
    readonly hosted: (app: AppId) => Effect.Effect<boolean, unknown>;
    readonly remove: (app: AppId) => Effect.Effect<boolean, unknown>;
  },
) =>
  Effect.forEach(apps, (app) =>
    Effect.gen(function* () {
      const allowed = data.mayEraseAgain(organization, app);
      if (yield* step(`hosted ${app}`, Effect.andThen(allowed, host.hosted(app)))) {
        const removal = step(`remove host ${app}`, Effect.andThen(allowed, host.remove(app)));
        while (!(yield* removal)) {}
      }
      while (!(yield* step(`erase ${app}`, data.eraseAgain(organization, app)))) {}
      return { app, erased: true };
    }),
  );
