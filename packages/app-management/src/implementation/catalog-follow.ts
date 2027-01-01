import {
  readInitialSource,
  readVersionSource,
  type App,
  type AppId,
  type AppRequirements,
  type BlobStorage,
  type Executor,
  type OwnerId,
  type SourceFiles,
  type Version,
  VersionId,
} from "@executor-js/sdk/core";
import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import {
  builtInCatalogPackage,
  CatalogReleaseInvalid,
  CatalogRequirementsChanged,
  CatalogReleaseStoresData,
  CatalogSourceDiffers,
  CatalogSourceNotPutBack,
  CatalogUpdatesStopped,
  CatalogUpdatesTurnedOff,
  type AutomaticUpdatesState,
  type CatalogFollowMode,
  type CatalogFollowOutcome,
  type CatalogMove,
  type CatalogMoveBegun,
  type CatalogMoveFound,
  type CatalogRelease,
  type CatalogUpdateRecord,
} from "../contracts/catalog-follow.ts";

export interface CatalogFollowHost {
  readonly executor: {
    readonly apps: Pick<
      Executor["apps"],
      | "activate"
      | "get"
      | "version"
      | "versions"
      | "history"
      | "revision"
      | "commit"
      | "build"
      | "deployReplacing"
    >;
  };
  readonly blobs: BlobStorage;
  readonly feed: URL;
}

export const catalogSourceDigest = (files: SourceFiles) =>
  Effect.gen(function* () {
    const pairs: Array<readonly [string, string]> = [];
    for (const file of files) {
      if ("object" in file || "encoding" in file) return undefined;
      pairs.push([file.path, file.content]);
    }
    pairs.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    const digest = yield* Effect.promise(() =>
      crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(pairs))),
    );
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(
      "",
    );
  });

const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).toSorted(([left], [right]) => (left < right ? -1 : 1)),
        )
      : item,
  );

export const sameRequirements = (running: AppRequirements, next: AppRequirements) => {
  const compared = (requirements: AppRequirements) =>
    canonical({
      accounts: Object.fromEntries(
        Object.entries(requirements.accounts).map(([name, requirement]) => [
          name,
          {
            scope: requirement.scope,
            cardinality: requirement.cardinality,
            provider: requirement.provider,
            hosts: requirement.definition.hosts?.toSorted() ?? null,
          },
        ]),
      ),
      events: requirements.events ?? {},
    });
  return compared(running) === compared(next);
};

const storesData = (requirements: AppRequirements) =>
  requirements.sql === true || requirements.database !== undefined;

const installedFrom = (app: App, feed: URL, name: string) => {
  const origin = app.copiedFrom;
  if (origin === null || origin.name !== name || name === builtInCatalogPackage) return false;
  const folder = new URL("apps/", feed).href;
  return (
    origin.reference.startsWith(folder) &&
    /^[^/?#]+\.json$/u.test(origin.reference.slice(folder.length))
  );
};

const Busy = Schema.Array(Schema.Struct({ busy: Schema.Union([Schema.Boolean, Schema.Number]) }));

const backgroundWork = (app: AppId) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql`select (
        exists (select 1 from executor_schedules where app = ${app})
        or exists (select 1 from executor_webhooks where app = ${app})
        or exists (select 1 from executor_workflow_runs where app = ${app})
      ) as busy`.pipe(Effect.flatMap(Schema.decodeUnknownEffect(Busy)));
    const busy = rows[0]?.busy;
    return busy === true || busy === 1;
  });

const updateMessage = "Update from the app catalog";
const undoMessage = "Go back to the version before an update from the app catalog";
const putBackMessage = "Undo an update from the app catalog that did not go live";
const savedFor = (message: string, version: VersionId) => `${message} (${version})`;

interface Target {
  readonly owner: OwnerId;
  readonly app: AppId;
}

const newestSource = (host: CatalogFollowHost, target: Target) =>
  Effect.gen(function* () {
    const [newest, previous] = yield* host.executor.apps.history(target);
    if (newest === undefined) return yield* new CatalogSourceDiffers();
    const files = yield* host.executor.apps.revision({ ...target, commit: newest.commit });
    return { newest, previous, digest: yield* catalogSourceDigest(files) };
  });

const mustContinue = <E, R>(mayContinue: Effect.Effect<boolean, E, R> | undefined) =>
  mayContinue === undefined
    ? Effect.void
    : mayContinue.pipe(
        Effect.flatMap((may) => (may ? Effect.void : Effect.fail(new CatalogUpdatesStopped()))),
      );

interface SavedUpdate {
  readonly version: VersionId;
  readonly before: string;
  readonly digest: string;
}

const putBackSource = <E = never, R = never>(
  host: CatalogFollowHost,
  target: Target,
  update: SavedUpdate,
  mayContinue?: Effect.Effect<boolean, E, R>,
) =>
  Effect.gen(function* () {
    const { newest, previous, digest } = yield* newestSource(host, target);
    const savedByUpdate =
      digest === update.digest && newest.message === savedFor(updateMessage, update.version);
    if (!savedByUpdate || previous === undefined) return;
    const files = yield* host.executor.apps.revision({ ...target, commit: previous.commit });
    if ((yield* catalogSourceDigest(files)) !== update.before) return;
    yield* mustContinue(mayContinue);
    yield* host.executor.apps.commit({
      ...target,
      expected: newest.commit,
      files,
      message: putBackMessage,
    });
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof CatalogUpdatesStopped ? cause : new CatalogSourceNotPutBack({ cause }),
    ),
  );

const takeBack = <E = never, R = never>(
  host: CatalogFollowHost,
  target: Target,
  update: SavedUpdate,
  mayContinue?: Effect.Effect<boolean, E, R>,
) =>
  Effect.gen(function* () {
    const { activeVersion } = yield* host.executor.apps.get(target);
    const running =
      activeVersion === null
        ? undefined
        : yield* catalogSourceDigest(yield* readVersionSource(host.blobs, activeVersion));
    if (running !== update.digest) yield* putBackSource(host, target, update, mayContinue);
  });

const outcomeOf = (error: {
  readonly _tag: string;
  readonly stage?: unknown;
  readonly reason?: unknown;
}): CatalogFollowOutcome => {
  switch (error._tag) {
    case "AppNotFound":
      return "removed";
    case "AppVersionChanged":
      return "conflict";
    case "CatalogUpdatesStopped":
      return "stopped";
    case "CatalogUpdatesTurnedOff":
      return "turned-off";
    case "CatalogSourceNotPutBack":
      return "unfinished";
    case "SourceError":
      return error.reason === "conflict" ? "source-differs" : "failed";
    case "CatalogSourceDiffers":
      return "source-differs";
    case "CatalogReleaseStoresData":
      return "stores-data";
    case "CatalogRequirementsChanged":
      return "requirements-changed";
    case "BuildMemoryExceeded":
      return "build-failed";
    case "VersionBuildFailed":
      return error.stage === "dependencies" ? "failed" : "build-failed";
    default:
      return "failed";
  }
};

type Dated = Pick<Version, "id" | "createdAt">;

const wasReplacedLater = (running: Dated, versions: ReadonlyArray<Dated>) => {
  const since = running.createdAt.getTime();
  return versions.some(({ id, createdAt }) => id !== running.id && createdAt.getTime() >= since);
};

const catalogId = (app: App, feed: URL) => {
  const name = app.copiedFrom?.name;
  if (name === undefined || !installedFrom(app, feed, name)) return undefined;
  const id = app.copiedFrom?.reference
    .slice(new URL("apps/", feed).href.length)
    .replace(/\.json$/u, "");
  return `@executor.sh/${id}` === name ? id : undefined;
};

const savedSource = (host: CatalogFollowHost, target: Target, app: App) =>
  Effect.gen(function* () {
    const [newest] = app.repository === null ? [] : yield* host.executor.apps.history(target);
    if (app.repository !== null && newest === undefined) return undefined;
    const files =
      newest === undefined
        ? yield* readInitialSource(host.blobs, app.code)
        : yield* host.executor.apps.revision({ ...target, commit: newest.commit });
    return { message: newest?.message, digest: yield* catalogSourceDigest(files) };
  });

const neverEdited = (versions: ReadonlyArray<Dated>, message: string | undefined) =>
  versions.length === 1 ||
  message?.startsWith(`${updateMessage} (`) === true ||
  message === putBackMessage;

const editedOrUnknown = (host: CatalogFollowHost, target: Target, app: App, running: string) =>
  Effect.gen(function* () {
    const saved = yield* savedSource(host, target, app);
    return saved?.digest === running &&
      neverEdited(yield* host.executor.apps.versions(target), saved.message)
      ? ("unknown-version" as const)
      : ("edited" as const);
  }).pipe(
    Effect.catch((error) =>
      error._tag === "AppNotFound"
        ? Effect.fail(error)
        : Effect.logWarning("Cannot tell whether a catalog app was edited", {
            app: target.app,
            error,
          }).pipe(Effect.as("not-followed" as const)),
    ),
  );

export const automaticUpdatesState = <E, R>(
  host: CatalogFollowHost,
  target: Target,
  recordOf: (id: string) => Effect.Effect<CatalogUpdateRecord | undefined, E, R>,
) =>
  Effect.gen(function* () {
    const app = yield* host.executor.apps.get(target);
    const id = catalogId(app, host.feed);
    if (id === undefined || app.activeVersion === null) return undefined;
    const record = yield* recordOf(id);
    if (record === undefined) return undefined;
    const versions = yield* host.executor.apps.versions(target);
    const running = yield* host.executor.apps.version({ ...target, version: app.activeVersion });
    if (storesData(running.requirements)) return undefined;
    const state = (value: AutomaticUpdatesState) => value;
    if (wasReplacedLater(running, versions)) return state("older-version");
    const digest = yield* catalogSourceDigest(yield* readVersionSource(host.blobs, running.id));
    const { follows, holds } = record;
    if (digest === undefined) return state("edited");
    const saved = yield* savedSource(host, target, app);
    if (saved?.digest !== digest) return state("edited");
    if (![record.digest, ...follows, ...holds].includes(digest)) {
      if (!neverEdited(versions, saved.message)) return state("edited");
      if (follows.length + holds.length > 0) return state("unknown-version");
    }
    if (yield* backgroundWork(app.id)) return state("background-work");
    return state(app.copiedFrom?.updates === false ? "off" : "on");
  }).pipe(Effect.withSpan("apps.catalog_follow.state", { attributes: { "app.id": target.app } }));

export const followCatalogRelease = <E = never, R = never>(
  host: CatalogFollowHost,
  input: {
    readonly owner: OwnerId;
    readonly app: AppId;
    readonly release: CatalogRelease;
    readonly mode: CatalogFollowMode;
    readonly starting?: (begun: CatalogMoveBegun) => Effect.Effect<void, E, R>;
    readonly mayContinue?: Effect.Effect<boolean, E, R>;
  },
) =>
  Effect.gen(function* () {
    const { release } = input;
    if ((yield* catalogSourceDigest(release.files)) !== release.digest)
      return yield* new CatalogReleaseInvalid({ package: release.package });
    const target = { owner: input.owner, app: input.app };
    const app = yield* host.executor.apps.get(target);
    if (!installedFrom(app, host.feed, release.package)) return "not-catalog" as const;
    const active = app.activeVersion;
    if (active === null) return "undeployed" as const;
    const running = yield* host.executor.apps.version({ ...target, version: active });
    const files = yield* readVersionSource(host.blobs, running.id);
    const digest = yield* catalogSourceDigest(files);
    if (digest === release.digest) return "current" as const;
    if (app.copiedFrom?.updates === false) return "turned-off" as const;
    if (digest === undefined) return "edited" as const;
    if (!release.follows.has(digest))
      return release.holds.has(digest)
        ? ("held" as const)
        : yield* editedOrUnknown(host, target, app, digest);
    if (storesData(running.requirements)) return "stores-data" as const;
    if (wasReplacedLater(running, yield* host.executor.apps.versions(target)))
      return "version-chosen" as const;
    if (yield* backgroundWork(app.id)) return "background-work" as const;
    if (app.repository === null) return "source-differs" as const;
    const runningSource = newestSource(host, target).pipe(
      Effect.flatMap(({ newest, digest: saved }) =>
        saved === digest ? Effect.succeed(newest.commit) : Effect.fail(new CatalogSourceDiffers()),
      ),
    );
    yield* runningSource;
    const requirementsUnchanged = (
      requirements: AppRequirements,
    ): Effect.Effect<void, CatalogReleaseStoresData | CatalogRequirementsChanged> =>
      storesData(requirements)
        ? Effect.fail(new CatalogReleaseStoresData())
        : sameRequirements(running.requirements, requirements)
          ? Effect.void
          : Effect.fail(new CatalogRequirementsChanged());
    if (input.mode === "report") {
      const built = yield* host.executor.apps.build({
        owner: app.owner,
        name: app.name,
        files: release.files,
      });
      yield* requirementsUnchanged(built.requirements);
      return "would-follow" as const;
    }
    const version = VersionId.make(`dpl_${crypto.randomUUID()}`);
    if (input.starting !== undefined)
      yield* input.starting({ from: running.id, to: version, digest: release.digest });
    let saving = false;
    const saveRelease = Effect.gen(function* () {
      yield* mustContinue(input.mayContinue);
      const { copiedFrom } = yield* host.executor.apps.get(target);
      if (copiedFrom?.updates === false) return yield* new CatalogUpdatesTurnedOff();
      const expected = yield* runningSource;
      saving = true;
      yield* host.executor.apps.commit({
        ...target,
        expected,
        files: release.files,
        message: savedFor(updateMessage, version),
      });
    });
    const services = yield* Effect.context<R>();
    const goLive = host.executor.apps.deployReplacing(
      { ...target, files: release.files, expectedVersion: running.id, version },
      (requirements) =>
        requirementsUnchanged(requirements).pipe(
          Effect.andThen(saveRelease),
          Effect.provideContext(services),
        ),
      ({ copiedFrom }) =>
        copiedFrom?.updates === false ? Effect.fail(new CatalogUpdatesTurnedOff()) : Effect.void,
    );
    const deployed = yield* goLive.pipe(
      Effect.tapError(() =>
        Effect.gen(function* () {
          if (!saving) return;
          yield* takeBack(host, target, { version, before: digest, digest: release.digest });
        }).pipe(
          Effect.mapError((cause) =>
            cause._tag === "CatalogSourceNotPutBack"
              ? cause
              : new CatalogSourceNotPutBack({ cause }),
          ),
        ),
      ),
    );
    yield* Effect.log("Catalog app updated", {
      app: app.id,
      replaced: running.id,
      version: deployed.version.id,
    });
    return "followed" as const;
  }).pipe(
    Effect.catch((error) => {
      const outcome = outcomeOf(error as { readonly _tag: string });
      return (
        outcome === "failed" || outcome === "build-failed" || outcome === "unfinished"
          ? Effect.logWarning("Catalog app was not updated", { app: input.app, outcome, error })
          : Effect.void
      ).pipe(Effect.as(outcome));
    }),
    Effect.tap((outcome) => Effect.annotateCurrentSpan("apps.catalog_follow.outcome", outcome)),
    Effect.withSpan("apps.catalog_follow.app", {
      attributes: { "app.id": input.app, "apps.catalog_follow.mode": input.mode },
    }),
  );

export const recoverCatalogMove = <E = never, R = never>(
  host: CatalogFollowHost,
  input: {
    readonly owner: OwnerId;
    readonly app: AppId;
    readonly begun: CatalogMoveBegun;
    readonly mayContinue?: Effect.Effect<boolean, E, R>;
  },
): Effect.Effect<CatalogMoveFound, never, R> =>
  Effect.gen(function* () {
    const { from, to, digest } = input.begun;
    const target = { owner: input.owner, app: input.app };
    const app = yield* host.executor.apps.get(target);
    const versions = yield* host.executor.apps.versions(target);
    if (versions.some(({ id }) => id === to)) return "went-live" as const;
    const before = yield* catalogSourceDigest(yield* readVersionSource(host.blobs, from));
    if (app.repository !== null && before !== undefined)
      yield* takeBack(host, target, { version: to, before, digest }, input.mayContinue);
    return "not-live" as const;
  }).pipe(
    Effect.catch((error) => {
      const tag = (error as { readonly _tag: string })._tag;
      return tag === "AppNotFound"
        ? Effect.succeed("removed" as const)
        : tag === "CatalogUpdatesStopped"
          ? Effect.succeed("stopped" as const)
          : Effect.logWarning("An unfinished catalog update could not be settled", {
              app: input.app,
              error,
            }).pipe(Effect.as("unfinished" as const));
    }),
    Effect.withSpan("apps.catalog_follow.recover", { attributes: { "app.id": input.app } }),
  );

export const undoCatalogMove = <E = never, R = never>(
  host: CatalogFollowHost,
  input: {
    readonly owner: OwnerId;
    readonly app: AppId;
    readonly move: CatalogMove;
    readonly mayContinue?: Effect.Effect<boolean, E, R>;
  },
) =>
  Effect.gen(function* () {
    const { move } = input;
    const target = { owner: input.owner, app: input.app };
    const app = yield* host.executor.apps.get(target);
    const message = savedFor(undoMessage, move.to);
    const [before, after] = yield* Effect.all([
      readVersionSource(host.blobs, move.from),
      readVersionSource(host.blobs, move.to),
    ]);
    const { newest, digest } = yield* newestSource(host, target);
    if (digest === undefined) return "changed-since" as const;
    const begun = newest.message === message && digest === (yield* catalogSourceDigest(before));
    if (begun && app.activeVersion === move.from) return "put-back" as const;
    const saveMovedAgain = (expected: typeof newest.commit) =>
      host.executor.apps.commit({
        ...target,
        expected,
        files: after,
        message: savedFor(updateMessage, move.to),
      });
    if (app.activeVersion !== move.to) {
      if (!begun) return "changed-since" as const;
      yield* mustContinue(input.mayContinue);
      yield* saveMovedAgain(newest.commit);
      return "changed-since" as const;
    }
    if (!begun && digest !== (yield* catalogSourceDigest(after))) return "changed-since" as const;
    yield* mustContinue(input.mayContinue);
    const saved = begun
      ? newest.commit
      : (yield* host.executor.apps.commit({
          ...target,
          expected: newest.commit,
          files: before,
          message,
        })).revision.commit;
    yield* host.executor.apps
      .activate({ ...target, version: move.from, expectedVersion: move.to })
      .pipe(
        Effect.catch((error) =>
          Effect.gen(function* () {
            const { activeVersion } = yield* host.executor.apps.get(target);
            if (activeVersion === move.from) return;
            yield* saveMovedAgain(saved);
            return yield* Effect.fail(error);
          }),
        ),
      );
    return "put-back" as const;
  }).pipe(
    Effect.catch((error) => {
      const tag = (error as { readonly _tag: string })._tag;
      return tag === "AppNotFound"
        ? Effect.succeed("removed" as const)
        : tag === "CatalogUpdatesStopped"
          ? Effect.succeed("stopped" as const)
          : Effect.logWarning("Catalog app was not put back", { app: input.app, error }).pipe(
              Effect.as("failed" as const),
            );
    }),
    Effect.withSpan("apps.catalog_follow.undo", { attributes: { "app.id": input.app } }),
  );
