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
  CatalogUpdatesTurnedOff,
  type AutomaticUpdatesState,
  type CatalogFollowMode,
  type CatalogFollowOutcome,
  type CatalogRelease,
  type CatalogUpdateRecord,
} from "../contracts/catalog-follow.ts";

export interface CatalogFollowHost {
  readonly executor: {
    readonly apps: Pick<
      Executor["apps"],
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
const putBackMessage = "Undo an update from the app catalog that did not go live";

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

const putBackSource = (
  host: CatalogFollowHost,
  target: Target,
  release: CatalogRelease,
  savedAs?: string,
) =>
  Effect.gen(function* () {
    const { newest, previous, digest } = yield* newestSource(host, target);
    const savedByUpdate =
      savedAs === undefined
        ? digest === release.digest && newest.message === updateMessage
        : newest.commit === savedAs;
    if (!savedByUpdate || previous === undefined) return;
    const files = yield* host.executor.apps.revision({ ...target, commit: previous.commit });
    const before = yield* catalogSourceDigest(files);
    if (before === undefined || !release.follows.has(before)) return;
    yield* host.executor.apps.commit({
      ...target,
      expected: newest.commit,
      files,
      message: putBackMessage,
    });
  }).pipe(Effect.mapError((cause) => new CatalogSourceNotPutBack({ cause })));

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
    const [newest] = app.repository === null ? [] : yield* host.executor.apps.history(target);
    const digest = yield* catalogSourceDigest(yield* readVersionSource(host.blobs, running.id));
    const { follows, holds } = record;
    if (digest === undefined) return state("edited");
    if (app.repository !== null && newest === undefined) return state("edited");
    const saved = yield* catalogSourceDigest(
      newest === undefined
        ? yield* readInitialSource(host.blobs, app.code)
        : yield* host.executor.apps.revision({ ...target, commit: newest.commit }),
    );
    if (saved !== digest) return state("edited");
    if (![record.digest, ...follows, ...holds].includes(digest)) {
      const untouched =
        versions.length === 1 ||
        newest?.message === updateMessage ||
        newest?.message === putBackMessage;
      if (!untouched) return state("edited");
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
    readonly interrupted?: boolean;
    readonly starting?: Effect.Effect<void, E, R>;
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
    if (input.mode === "apply" && input.interrupted === true && app.repository !== null)
      yield* putBackSource(host, target, release);
    if (app.copiedFrom?.updates === false) return "turned-off" as const;
    if (digest === undefined || !release.follows.has(digest)) return "not-followed" as const;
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
    if (input.starting !== undefined) yield* input.starting;
    let saving = false;
    let savedAs: string | undefined;
    const saveRelease = Effect.gen(function* () {
      const { copiedFrom } = yield* host.executor.apps.get(target);
      if (copiedFrom?.updates === false) return yield* new CatalogUpdatesTurnedOff();
      const expected = yield* runningSource;
      saving = true;
      const { revision } = yield* host.executor.apps.commit({
        ...target,
        expected,
        files: release.files,
        message: updateMessage,
      });
      savedAs = revision.commit;
    });
    const goLive = host.executor.apps.deployReplacing(
      { ...target, files: release.files, expectedVersion: running.id },
      (requirements) => requirementsUnchanged(requirements).pipe(Effect.andThen(saveRelease)),
    );
    const deployed = yield* goLive.pipe(
      Effect.tapError(() =>
        Effect.gen(function* () {
          if (!saving) return;
          const { activeVersion } = yield* host.executor.apps.get(target);
          const live =
            activeVersion === null
              ? undefined
              : yield* catalogSourceDigest(yield* readVersionSource(host.blobs, activeVersion));
          if (live !== release.digest) yield* putBackSource(host, target, release, savedAs);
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
