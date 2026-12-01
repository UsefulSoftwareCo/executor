import type { AppBeforeWrite, ResourceLifecycle } from "../contracts/executor.ts";
import { AppWorkflowsActive, type PlainApp } from "../contracts/apps.ts";
import { AppWebhooksActive } from "../contracts/apps.ts";
import { appSlug } from "../contracts/app-slug.ts";
import { Clock, Effect, Schema, Struct } from "effect";
import type { HostCrypto } from "./host-crypto.ts";
import { SqlError } from "effect/sql";
import {
  App,
  DeployedApp,
  AppNameTaken,
  AppNotFound,
  AppNotDeployed,
  AppSlugTaken,
  AppRequirements,
  RetainedVersion,
  type AppCopyOrigin,
  type AppCopySnapshot,
} from "../contracts/apps.ts";
import { makeAppAuthoring } from "./app-authoring.ts";
import {
  AppVersionChanged,
  Version,
  VersionBuildFailed,
  BuildMemoryExceeded,
  BuildUnanswered,
  VersionNotFound,
  VersionSummary,
  SourceFiles,
} from "../contracts/version.ts";
import type { Executor } from "../contracts/executor.ts";
import {
  RuntimeBuildFailed,
  RuntimeAppsDependencyMissing,
  RuntimeProtocolUnsupported,
  type Runtime,
} from "../contracts/runtime.ts";
import {
  AppCodeId,
  AppId,
  VersionId,
  OwnerId,
  StorageError,
  JsonObject,
  type ProviderId,
} from "../contracts/shared.ts";
import { StoredApp, StoredVersion } from "../contracts/storage.ts";
import { query, transaction, type Query } from "./database.ts";
import { removeToolSearch } from "./tool-search-store.ts";
import { identifyProvider } from "./provider.ts";
import { recordStoredIdentities } from "./provider-identities.ts";
import { setupHelp, setupHelpProblems } from "./help-text.ts";
import type { MarkdownReader } from "../contracts/markdown.ts";
import {
  CodeFiles,
  SourceError,
  splitSource,
  type AppSourceStorage,
  type RepositoryBackend,
} from "../contracts/source.ts";
import type { Registry } from "../contracts/registry.ts";
import { resolvePublication } from "./registry.ts";

import { BlobStoreError, type BlobStorage } from "../contracts/blobs.ts";
import { readVersionSource, writeVersionSource } from "./version-source.ts";
import { readInitialSource, writeInitialSource } from "./initial-source.ts";
import {
  releasePublicFiles,
  retainPublicFiles,
  servedPath,
  storeBytes,
  writePublicManifest,
  type StoredBytes,
} from "./public-files.ts";

type DeployInput = NonNullable<Parameters<Executor["apps"]["deploy"]>[0]>;

export const versionBuildFailed = (owner: OwnerId, name: string, error: RuntimeBuildFailed) => {
  const { stage, dependency, location } = error;
  const hint =
    dependency === undefined ? undefined : `Add ${dependency} to package.json dependencies.`;
  const detail =
    error.declaration !== undefined
      ? error.declaration.message
      : error.message.length > 0
        ? error.message
        : hint;
  const where =
    location === undefined || detail?.includes(location.file) === true
      ? ""
      : ` in ${location.file}${location.line === undefined ? "" : `:${location.line}${location.column === undefined ? "" : `:${location.column}`}`}`;
  return new VersionBuildFailed({
    owner,
    name,
    reason: hint ?? error.declaration?.message ?? "App build failed",
    stage,
    ...(location === undefined ? {} : { location }),
    message: `App build failed at the ${stage} stage${where}${detail === undefined ? "." : `: ${detail}`}`,
  });
};

export const storedApp = (db: Query, input: Parameters<Executor["apps"]["get"]>[0]) =>
  Effect.gen(function* () {
    const row = yield* query(() =>
      db.findFirst("apps", {
        where: (b) =>
          b.and(
            b("id", "=", input.app),
            input.owner === undefined ? true : b("owner", "=", input.owner),
          ),
      }),
    );
    if (row === null) return yield* Effect.fail(new AppNotFound({ app: input.app }));
    return yield* Schema.decodeUnknownEffect(StoredApp)(row).pipe(
      Effect.mapError(() => new StorageError()),
    );
  });

export const lockApp = (db: Query, input: Parameters<Executor["apps"]["get"]>[0]) =>
  Effect.gen(function* () {
    const app = yield* storedApp(db, input);
    yield* query(() =>
      db.updateMany("apps", {
        where: (b) => b.and(b("id", "=", app.id), b("code", "=", app.code)),
        set: { code: app.code },
      }),
    );
    return yield* storedApp(db, input);
  });

export const storedVersion = (
  db: Query,
  app: Pick<StoredApp, "id" | "code" | "activeVersion">,
  version: VersionId | null = app.activeVersion,
  versionOwner?: OwnerId,
) =>
  Effect.gen(function* () {
    if (version === null) return yield* new AppNotDeployed({ app: app.id });
    const row = yield* query(() =>
      db.findFirst("deployments", {
        where: (b) =>
          b.and(
            b("id", "=", version),
            b("code", "=", app.code),
            versionOwner === undefined ? true : b("owner", "=", versionOwner),
          ),
      }),
    );
    if (row === null) return yield* Effect.fail(new VersionNotFound({ app: app.id, version }));
    return yield* Schema.decodeUnknownEffect(StoredVersion)(row).pipe(
      Effect.mapError(() => new StorageError()),
    );
  });

const StoredVersionRequirements = Schema.Struct({ requirements: AppRequirements });

const hadMigrations = (db: Query, code: AppCodeId) =>
  query(() =>
    db.findMany("deployments", { select: ["requirements"], where: (b) => b("code", "=", code) }),
  ).pipe(
    Effect.flatMap((rows) =>
      Effect.forEach(rows, (row) =>
        Schema.decodeUnknownEffect(StoredVersionRequirements)(row).pipe(
          Effect.mapError(() => new StorageError()),
        ),
      ),
    ),
    Effect.map((deployed) => deployed.some((version) => version.requirements.sql === true)),
  );
const AppProjection = Schema.Struct({
  app: StoredApp,
  version: Schema.NullOr(StoredVersionRequirements),
});
const projectedApp = (row: { readonly app: unknown; readonly version: unknown }) =>
  Schema.decodeUnknownEffect(AppProjection)(row).pipe(
    Effect.mapError(() => new StorageError()),
    Effect.flatMap(({ app, version }) => {
      if (app.activeVersion !== null && version === null) return Effect.fail(new StorageError());
      return Effect.succeed({
        ...Struct.omit(app, ["deploySequence", "activatedSequence"]),
        requirements: version === null ? { accounts: {} } : version.requirements,
      } as PlainApp);
    }),
  );

export const gotApp = (row: { readonly deployment: unknown }) => {
  const { deployment: version, ...app } = row;
  return projectedApp({ app, version });
};

const chooseProviderIds = <
  Entry extends {
    readonly slot: string;
    readonly provider: {
      readonly identity: ProviderId;
      readonly legacy: ProviderId;
      readonly shared: { readonly name: string };
    };
  },
>(
  db: Query,
  crypto: HostCrypto,
  entries: ReadonlyArray<Entry>,
  previous: AppRequirements["accounts"] | undefined,
) =>
  Effect.gen(function* () {
    const identities = new Set(entries.map(({ provider }) => provider.identity));
    const kept = yield* Effect.forEach(Object.entries(previous ?? {}), ([slot, required]) =>
      identities.has(required.provider)
        ? Effect.succeed({ slot, identity: required.provider, provider: required.provider })
        : identifyProvider(required.definition, crypto).pipe(
            Effect.map(({ identity }) => ({ slot, identity, provider: required.provider })),
          ),
    );
    const continued = entries.map((entry) => {
      const same = kept.filter((item) => item.identity === entry.provider.identity);
      return (same.find((item) => item.slot === entry.slot) ?? same[0])?.provider;
    });
    const open = entries.filter((_, index) => continued[index] === undefined);
    yield* recordStoredIdentities(
      db,
      crypto,
      new Set(open.map(({ provider }) => provider.shared.name)),
    );
    const rows =
      open.length === 0
        ? []
        : yield* query(() =>
            db.findMany("providers", {
              select: ["id", "identity"],
              where: (b) =>
                b.or(
                  b(
                    "identity",
                    "in",
                    open.map(({ provider }) => provider.identity),
                  ),
                  b(
                    "id",
                    "in",
                    open.map(({ provider }) => provider.legacy),
                  ),
                ),
            }),
          );
    return entries.map((entry, index) => {
      const { identity, legacy } = entry.provider;
      const exact = rows.some((row) => row.id === legacy) ? legacy : undefined;
      const stored = rows
        .filter((row) => row.identity === identity)
        .map((row) => row.id)
        .toSorted()[0];
      return {
        ...entry,
        provider: { ...entry.provider, id: continued[index] ?? exact ?? stored ?? identity },
      };
    });
  });

function project(db: Query, app: StoredApp) {
  if (app.activeVersion === null)
    return Effect.succeed({
      ...Struct.omit(app, ["deploySequence", "activatedSequence"]),
      requirements: { accounts: {} },
    });
  return query(() =>
    db.findFirst("deployments", {
      select: ["requirements"],
      where: (b) => b.and(b("id", "=", app.activeVersion), b("code", "=", app.code)),
    }),
  ).pipe(
    Effect.flatMap((row) =>
      row === null
        ? Effect.fail(new StorageError())
        : Schema.decodeUnknownEffect(StoredVersionRequirements)(row).pipe(
            Effect.mapError(() => new StorageError()),
          ),
    ),

    Effect.map((version): App => ({
      ...Struct.omit(app, ["deploySequence", "activatedSequence"]),
      requirements: version.requirements,
    })),
  );
}

const appWriteFailure = (app: Pick<StoredApp, "owner" | "name" | "slug">) => (error: unknown) => {
  if (SqlError.isSqlError(error) && Schema.is(SqlError.UniqueViolation)(error.reason)) {
    if (error.reason.constraint === "executor_apps_owner_name")
      return new AppNameTaken({ owner: app.owner, name: app.name });
    if (error.reason.constraint === "executor_apps_owner_slug")
      return new AppSlugTaken({ owner: app.owner, slug: app.slug });
  }
  return new StorageError();
};
const webhookSourcesPending = (db: Query, app: AppId) =>
  Effect.gen(function* () {
    const joined = new Date(yield* Clock.currentTimeMillis);
    yield* query(() =>
      db.updateMany("webhookSources", {
        where: (b) =>
          b.and(b("app", "=", app), b("status", "!=", "removing"), b("lease", "is", null)),
        set: { status: "pending", failure: null, retries: 0, leaseUntil: joined },
      }),
    );
    yield* query(() =>
      db.updateMany("webhookSources", {
        where: (b) =>
          b.and(b("app", "=", app), b("status", "!=", "removing"), b("lease", "is not", null)),
        set: { status: "pending", failure: null, retries: 0 },
      }),
    );
  });

export const createApp = (db: Query, app: StoredApp) => {
  const { activeVersion, ...row } = app;
  return db
    .create("apps", { ...row, activeDeployment: activeVersion })
    .pipe(Effect.mapError(appWriteFailure(app)));
};

export const makeApps = (
  db: Query,
  runtime: Runtime,
  crypto: HostCrypto,
  sources: AppSourceStorage,
  repositories: RepositoryBackend,
  registry: Registry,
  blobs: BlobStorage,
  markdown: MarkdownReader,
  lifecycle?: ResourceLifecycle,
) => {
  const authoring = makeAppAuthoring(db, sources, repositories, blobs, crypto, lifecycle);
  const buildSource = <E = never>(
    owner: OwnerId,
    name: string,
    suppliedFiles: unknown,
    options: {
      readonly retain?: false;
      readonly unanswered?: () => E;
      readonly previous?: AppRequirements["accounts"];
    } = {},
  ) =>
    Effect.gen(function* () {
      const files = yield* Schema.decodeUnknownEffect(SourceFiles)(suppliedFiles).pipe(
        Effect.mapError(
          () =>
            new VersionBuildFailed({
              owner,
              name,
              reason: "Invalid source files",
              stage: "source",
              message: "App build failed: the source files are invalid.",
            }),
        ),
      );
      const invalidSource = (message: string) =>
        new VersionBuildFailed({
          owner: owner,
          name: name,
          reason: message,
          stage: "source",
          message: `App build failed: ${message}`,
        });
      const split = splitSource(files);
      const codeFiles = yield* Schema.decodeUnknownEffect(CodeFiles)(split.code).pipe(
        Effect.mapError(() => invalidSource("the source files are invalid.")),
      );
      const built = yield* runtime
        .build({
          files: codeFiles,
          public: split.public.map((file) => servedPath(file.path)),
          ...(options.retain === false ? { retain: false } : {}),
        })
        .pipe(
          Effect.mapError((error) =>
            Schema.is(BuildMemoryExceeded)(error)
              ? error
              : options.unanswered !== undefined &&
                  Schema.is(RuntimeBuildFailed)(error) &&
                  error.unanswered === true
                ? options.unanswered()
                : Schema.is(RuntimeProtocolUnsupported)(error)
                  ? new VersionBuildFailed({
                      owner,
                      name,
                      reason: `${error.message} Declare a supported apps version.`,
                      message: `${error.message} Declare a supported apps version.`,
                    })
                  : Schema.is(RuntimeAppsDependencyMissing)(error)
                    ? new VersionBuildFailed({
                        owner,
                        name,
                        reason: error.message,
                        message: error.message,
                      })
                    : Schema.is(BlobStoreError)(error)
                      ? new StorageError()
                      : versionBuildFailed(owner, name, error),
          ),
        );
      const declared = [
        ...Object.entries(built.requirements.accounts.app).map(
          ([slot, value]) => [slot, "app" as const, value] as const,
        ),
        ...Object.entries(built.requirements.accounts.user).map(
          ([slot, value]) => [slot, "user" as const, value] as const,
        ),
      ];
      const repeated = declared.find(
        ([slot], index) => declared.findIndex(([other]) => other === slot) !== index,
      );
      if (repeated !== undefined) {
        const reason = `The requirement "${repeated[0]}" is declared as both an app and a user account.`;
        return yield* new VersionBuildFailed({
          owner: owner,
          name: name,
          reason,
          message: reason,
        });
      }
      const identified = yield* Effect.forEach(declared, ([slot, scope, value]) =>
        identifyProvider(value.definition, crypto).pipe(
          Effect.map((provider) => ({
            slot,
            scope,
            provider,
            cardinality: value.cardinality,
            health: value.health,
          })),
        ),
      );
      const helpProblems = yield* setupHelpProblems(
        markdown,
        identified.flatMap(({ slot, provider }) =>
          setupHelp(provider.definition).map((help) => ({
            ...help,
            where: `Requirement "${slot}" (provider "${provider.definition.name}") ${help.where}`,
          })),
        ),
      );
      if (helpProblems.length > 0)
        return yield* new VersionBuildFailed({
          owner,
          name,
          reason: "Invalid setup help",
          stage: "declaration",
          message: `App build failed: setup help must be Markdown with absolute https links and no HTML or images. ${helpProblems.map((problem) => `${problem}.`).join(" ")}`,
        });
      const entries = yield* chooseProviderIds(db, crypto, identified, options.previous);
      const requirements: AppRequirements = {
        ...(built.requirements.capabilities === undefined
          ? {}
          : { capabilities: built.requirements.capabilities }),
        ...(built.requirements.database === undefined
          ? {}
          : { database: built.requirements.database }),
        ...(built.requirements.sql === true ? { sql: true as const } : {}),
        ...(built.requirements.events === undefined ? {} : { events: built.requirements.events }),
        ...(built.requirements.icons === undefined ? {} : { icons: built.requirements.icons }),
        accounts: Object.fromEntries(
          entries.map(({ slot, scope, provider, cardinality, health }) => [
            slot,
            {
              scope,
              provider: provider.id,
              definition: provider.definition,
              cardinality,
              ...(health === undefined ? {} : { health }),
            },
          ]),
        ),
      };
      return { files, built, entries, requirements, codeFiles, split, invalidSource };
    });
  const deploy = <E = never, U = never>(
    input: DeployInput,
    copiedFrom: AppCopyOrigin | null = null,
    stored?: StoredBytes,
    reserved?: AppId,
    replacing?: {
      readonly guard: (
        app: { readonly id: AppId; readonly activeVersion: VersionId | null },
        activates: boolean,
      ) => Effect.Effect<void, E>;
      readonly unanswered: (name: string) => U;
    },
    beforeWrite?: (app: AppBeforeWrite, files: SourceFiles) => Effect.Effect<void, E>,
  ) =>
    Effect.gen(function* () {
      const checkedFiles =
        beforeWrite === undefined || input.app === undefined
          ? undefined
          : input.commit === undefined
            ? input.files
            : yield* sources.read({
                code: (yield* storedApp(db, { app: input.app, owner: input.owner })).code,
                commit: input.commit,
              });
      const before =
        input.app === undefined
          ? null
          : yield* transaction(db, (tx) =>
              Effect.gen(function* () {
                const current = yield* lockApp(tx, { app: input.app, owner: input.owner });
                if (replacing !== undefined) yield* replacing.guard(current, true);
                if (beforeWrite !== undefined && checkedFiles !== undefined)
                  yield* beforeWrite(current, checkedFiles);
                const deploySequence = current.deploySequence + 1;
                yield* query(() =>
                  tx.updateMany("apps", {
                    where: (b) => b("id", "=", current.id),
                    set: { deploySequence },
                  }),
                );
                return { ...current, deploySequence };
              }),
            );
      const deployName = before === null ? input.name : before.name;
      if (deployName === undefined) return yield* new StorageError();
      if (before === null) {
        const taken = yield* query(() =>
          db.findFirst("apps", {
            where: (b) => b.and(b("owner", "=", input.owner), b("name", "=", deployName)),
          }),
        );
        if (taken !== null)
          return yield* new AppNameTaken({ owner: input.owner, name: deployName });
      }
      const code =
        before === null ? AppCodeId.make(`code_${yield* crypto.random.uuidV4()}`) : before.code;
      const sequence = before === null ? 1 : before.deploySequence;
      const suppliedFiles =
        checkedFiles ??
        (input.commit === undefined
          ? input.files
          : yield* sources.read({ code, commit: input.commit }));
      const previous = before === null ? undefined : (yield* project(db, before)).requirements;
      const { files, built, entries, requirements, codeFiles, split, invalidSource } =
        yield* buildSource(input.owner, deployName, suppliedFiles, {
          ...(replacing === undefined
            ? {}
            : { unanswered: () => replacing.unanswered(deployName) }),
          ...(previous === undefined ? {} : { previous: previous.accounts }),
        });
      const appId = before?.id ?? reserved ?? AppId.make(`app_${yield* crypto.random.uuidV4()}`);
      const droppedMigrations = (target: Query, app: AppCodeId) =>
        requirements.sql === true
          ? Effect.void
          : hadMigrations(target, app).pipe(
              Effect.flatMap((had) => {
                if (!had) return Effect.void;
                const message =
                  "App migration failed: this app's database has applied migrations, but the build has no migrations/. Applied migrations cannot be removed: restore them and deploy again. The previous version is still active.";
                return Effect.fail(
                  new VersionBuildFailed({
                    owner: input.owner,
                    name: deployName,
                    stage: "migrate",
                    reason: message,
                    message,
                  }),
                );
              }),
            );
      const publicFiles = yield* retainPublicFiles(
        blobs,
        code,
        split.public,
        stored ?? (before === null ? undefined : ({ object }) => sources.blob(code, object)),
      ).pipe(
        Effect.catchTag(
          "SourceError",
          (error): Effect.Effect<never, VersionBuildFailed | StorageError> =>
            error.reason === "limit"
              ? Effect.fail(
                  invalidSource(
                    "the ui/public/ files exceed Executor's limits: at most 10,000 files, each at most 32 MB and 1 GB in total.",
                  ),
                )
              : error.reason === "invalid-source"
                ? Effect.fail(
                    invalidSource(
                      "a ui/public/ file cannot be read: public paths may not be index.html or under _executor/, and stored files must name blobs of the app's repository.",
                    ),
                  )
                : Effect.fail(new StorageError()),
        ),
      );
      if (publicFiles.manifest.length > 0)
        yield* writePublicManifest(blobs, built.build, {
          code,
          files: publicFiles.manifest,
        }).pipe(Effect.mapError(() => new StorageError()));
      const retainedFiles: SourceFiles = [...codeFiles, ...publicFiles.retained];
      if (before !== null) yield* droppedMigrations(db, before.code);
      if (requirements.sql === true)
        yield* runtime.migrate({ app: appId, build: built.build }).pipe(
          Effect.mapError((error) => {
            const message = `App migration failed${error.message.length === 0 ? "." : `: ${error.message}`}`;
            return new VersionBuildFailed({
              owner: input.owner,
              name: deployName,
              stage: "migrate",
              reason: message,
              message,
            });
          }),
          Effect.withSpan("sdk.apps.migrate"),
        );

      const version = {
        id: VersionId.make(`dpl_${yield* crypto.random.uuidV4()}`),
        code,
        owner: input.owner,
        sourceCommit: input.commit ?? null,
        build: built.build,
        createdAt: new Date(yield* Clock.currentTimeMillis),
      };
      yield* writeVersionSource(blobs, version.id, retainedFiles);
      if (before === null) yield* writeInitialSource(blobs, code, retainedFiles);
      return yield* transaction(db, (tx) =>
        Effect.gen(function* () {
          const row = yield* query(() =>
            tx.findFirst("apps", {
              where: (b) =>
                input.app !== undefined
                  ? b.and(b("id", "=", input.app), b("owner", "=", input.owner))
                  : b.and(b("owner", "=", input.owner), b("name", "=", deployName)),
            }),
          );
          const existing =
            row === null ? undefined : yield* lockApp(tx, { app: row.id, owner: input.owner });
          if (existing !== undefined && existing.code !== code)
            return yield* new AppNameTaken({ owner: input.owner, name: deployName });
          if (before !== null && existing === undefined)
            return yield* new AppNotFound({ app: before.id });
          if (input.app !== undefined && existing === undefined)
            return yield* Effect.fail(new AppNotFound({ app: input.app }));
          if (existing !== undefined && input.app === undefined)
            return yield* Effect.fail(new AppNameTaken({ owner: input.owner, name: deployName }));
          if (existing !== undefined) yield* droppedMigrations(tx, existing.code);
          const createdAt = new Date(yield* Clock.currentTimeMillis);
          const promote = existing === undefined || sequence > existing.activatedSequence;
          if (replacing !== undefined && existing !== undefined)
            yield* replacing.guard(existing, promote);
          for (const { provider } of entries) {
            const definition = yield* Schema.decodeUnknownEffect(JsonObject)(provider.shared).pipe(
              Effect.mapError(() => new StorageError()),
            );
            yield* query(() =>
              tx.upsert("providers", {
                where: (b) => b("id", "=", provider.id),
                create: { id: provider.id, definition, identity: provider.identity },
                update: { definition, identity: provider.identity },
              }),
            );
          }
          const encodedRequirements = yield* Schema.encodeEffect(
            Schema.toCodecJson(AppRequirements),
          )(requirements).pipe(Effect.mapError(() => new StorageError()));
          yield* query(() =>
            tx.create("deployments", {
              ...version,
              requirements: encodedRequirements,
              fileCount: files.length,
            }),
          );
          const app = {
            id: appId,
            code,
            repository: existing === undefined ? null : existing.repository,
            owner: input.owner,
            name: existing?.name ?? deployName,
            slug: appSlug(existing?.name ?? deployName),
            activeVersion: promote ? version.id : existing.activeVersion,
            copiedFrom: existing === undefined ? copiedFrom : existing.copiedFrom,
            createdAt: existing === undefined ? createdAt : existing.createdAt,
          };
          if (existing === undefined) {
            yield* createApp(tx, {
              ...app,
              name: deployName,
              deploySequence: sequence,
              activatedSequence: sequence,
            });
            if (lifecycle) yield* lifecycle.appCreated({ ...app, requirements });
          } else if (promote)
            yield* query(() =>
              tx.updateMany("apps", {
                where: (b) => b("id", "=", app.id),
                set: { activeDeployment: version.id, activatedSequence: sequence },
              }),
            );
          if (promote) yield* webhookSourcesPending(tx, app.id);
          const projected = promote
            ? { ...app, requirements }
            : yield* project(tx, { ...existing, ...app });
          const deployedApp = yield* Schema.decodeUnknownEffect(DeployedApp)(projected).pipe(
            Effect.mapError(() => new StorageError()),
          );
          return { app: deployedApp, version };
        }),
      );
    }).pipe(Effect.withSpan("sdk.apps.deploy"));
  const remove = <E = never>(
    input: Parameters<Executor["apps"]["remove"]>[0],
    beforeWrite?: (app: AppBeforeWrite) => Effect.Effect<void, E>,
  ) =>
    transaction(db, (tx) =>
      Effect.gen(function* () {
        const app = yield* query(() =>
          tx.findFirst("apps", {
            where: (b) =>
              input.owner === undefined
                ? b("id", "=", input.app)
                : b.and(b("id", "=", input.app), b("owner", "=", input.owner)),
          }),
        );
        if (app !== null) {
          if (beforeWrite !== undefined)
            yield* beforeWrite(
              yield* Schema.decodeUnknownEffect(StoredApp)(app).pipe(
                Effect.mapError(() => new StorageError()),
              ),
            );
          yield* query(() =>
            tx.updateMany("apps", {
              where: (b) => b("id", "=", app.id),
              set: { createdAt: app.createdAt },
            }),
          );
          const live = yield* query(() =>
            tx.findFirst("webhooks", {
              where: (b) => b.and(b("app", "=", app.id), b("status", "!=", "stopped")),
            }),
          );
          if (live !== null) return yield* new AppWebhooksActive({ app: app.id });
          const run = yield* query(() =>
            tx.findFirst("workflowRuns", {
              where: (b) =>
                b.and(
                  b("app", "=", app.id),
                  b.or(b("status", "=", "queued"), b("status", "=", "running")),
                ),
            }),
          );
          if (run !== null) return yield* new AppWorkflowsActive({ app: app.id });
          if (lifecycle) yield* lifecycle.appRemoving(app.id);
          yield* query(() =>
            tx.deleteMany("workflowRuns", { where: (b) => b("app", "=", app.id) }),
          );

          yield* query(() => tx.deleteMany("webhooks", { where: (b) => b("app", "=", app.id) }));
          const subscriptions = yield* query(() =>
            tx.findMany("eventSubscriptions", {
              select: ["id"],
              where: (b) => b("app", "=", app.id),
            }),
          );
          if (subscriptions.length > 0) {
            yield* query(() =>
              tx.deleteMany("eventDeliveries", {
                where: (b) =>
                  b(
                    "subscription",
                    "in",
                    subscriptions.map((subscription) => subscription.id),
                  ),
              }),
            );
            yield* query(() =>
              tx.deleteMany("eventSubscriptions", { where: (b) => b("app", "=", app.id) }),
            );
          }
          yield* query(() => tx.deleteMany("events", { where: (b) => b("app", "=", app.id) }));
          yield* query(() => tx.deleteMany("appRecords", { where: (b) => b("app", "=", app.id) }));
          yield* query(() =>
            tx.deleteMany("scheduledRuns", { where: (b) => b("app", "=", app.id) }),
          );
          yield* query(() => tx.deleteMany("schedules", { where: (b) => b("app", "=", app.id) }));
          yield* query(() =>
            tx.deleteMany("webhookSources", { where: (b) => b("app", "=", app.id) }),
          );
          yield* query(() =>
            tx.deleteMany("accountChecks", { where: (b) => b("app", "=", app.id) }),
          );
          yield* removeToolSearch(tx, [app.id]);
          yield* query(() => tx.deleteMany("apps", { where: (b) => b("id", "=", app.id) }));
        }
        return { app: input.app, code: app === null ? null : AppCodeId.make(app.code) };
      }),
    ).pipe(
      Effect.tap(({ code }) =>
        code === null
          ? Effect.void
          : releasePublicFiles(blobs, code).pipe(
              Effect.catch(() =>
                Effect.logWarning("Releasing a removed app's public files failed", { code }),
              ),
            ),
      ),
      Effect.map(({ app }) => ({ app })),
      Effect.withSpan("sdk.apps.remove"),
    );
  const copy = <E = never>(
    input: Parameters<Executor["apps"]["copy"]>[0],
    reserved?: { readonly id: AppId; readonly save?: boolean | undefined },
    beforeWrite?: (app: AppBeforeWrite) => Effect.Effect<void, E>,
  ) =>
    Effect.gen(function* () {
      const from = input.from;
      const snapshot: AppCopySnapshot & { readonly stored?: StoredBytes } =
        typeof from !== "string"
          ? "package" in from
            ? {
                ...(yield* resolvePublication(registry, from)),
                stored: yield* registry.files(from.package, from.commit).pipe(
                  Effect.map(
                    (read): StoredBytes =>
                      ({ path }) =>
                        read(path).pipe(
                          Effect.mapError(() => new SourceError({ reason: "not-found" })),
                        ),
                  ),
                ),
              }
            : from
          : yield* Effect.gen(function* () {
              const parent = yield* storedApp(db, { app: from });
              if (beforeWrite !== undefined) yield* beforeWrite(parent);
              if (parent.activeVersion !== null) {
                const version = yield* storedVersion(db, parent, parent.activeVersion);
                return {
                  files: yield* readVersionSource(blobs, version.id),
                  stored: storeBytes(blobs, parent.code),
                  origin: {
                    reference: `app:${parent.id}`,
                    name: parent.name,
                    commit: version.sourceCommit,
                  },
                  activation: "deploy" as const,
                };
              }
              const workspace =
                parent.repository === null
                  ? {
                      files: yield* readInitialSource(blobs, parent.code),
                      revision: { commit: null },
                    }
                  : yield* sources.workspace(parent.code);
              if (workspace === null) return yield* new SourceError({ reason: "not-found" });
              return {
                files: workspace.files,
                stored:
                  parent.repository === null
                    ? storeBytes(blobs, parent.code)
                    : ({ object }: Parameters<StoredBytes>[0]) => sources.blob(parent.code, object),
                origin: {
                  reference: `app:${parent.id}`,
                  name: parent.name,
                  commit: workspace.revision.commit,
                },
                activation: "save" as const,
              };
            });
      const create = { owner: input.owner, name: input.name, files: snapshot.files };
      return snapshot.activation === "deploy" && reserved?.save !== true
        ? (yield* deploy(create, snapshot.origin, snapshot.stored, reserved?.id)).app
        : yield* authoring.create(create, snapshot.origin, snapshot.stored, reserved?.id);
    }).pipe(Effect.withSpan("sdk.apps.copy"));
  return {
    ...authoring,
    deploy: (input: DeployInput) => deploy(input),
    deployReplacing: (input: Parameters<Executor["apps"]["deployReplacing"]>[0]) =>
      deploy(
        { owner: input.owner, app: input.app, files: input.files },
        null,
        undefined,
        undefined,
        {
          guard: (app, activates) =>
            app.activeVersion === input.expectedVersion && activates
              ? Effect.void
              : Effect.fail(
                  new AppVersionChanged({
                    app: app.id,
                    expected: input.expectedVersion,
                    current: app.activeVersion,
                  }),
                ),
          unanswered: (name) => new BuildUnanswered({ owner: input.owner, name }),
        },
      ).pipe(Effect.withSpan("sdk.apps.deploy_replacing")),
    build: (input: Parameters<Executor["apps"]["build"]>[0]) =>
      buildSource(input.owner, input.name, input.files, {
        retain: false,
        unanswered: () => new BuildUnanswered({ owner: input.owner, name: input.name }),
      }).pipe(
        Effect.map(({ requirements }) => ({ requirements })),
        Effect.withSpan("sdk.apps.build"),
      ),
    copy: (input: Parameters<Executor["apps"]["copy"]>[0]) => copy(input),
    copyAs: (input: Parameters<Executor["apps"]["copyAs"]>[0]) => copy(input, input),
    get: (input: Parameters<Executor["apps"]["get"]>[0]) =>
      Effect.gen(function* () {
        const row = yield* query(() =>
          db.findFirst("apps", {
            join: (b) => b.deployment({ select: ["requirements"] }),
            where: (b) =>
              b.and(
                b("id", "=", input.app),
                input.owner === undefined ? true : b("owner", "=", input.owner),
              ),
          }),
        );
        if (row === null) return yield* new AppNotFound({ app: input.app });
        return yield* gotApp(row);
      }).pipe(Effect.withSpan("sdk.apps.get")),
    list: (input: NonNullable<Parameters<Executor["apps"]["list"]>[0]> = {}) =>
      Effect.gen(function* () {
        const rows = yield* query(() =>
          db.findMany("apps", {
            join: (b) => b.deployment({ select: ["requirements"] }),
            where: (b) =>
              b.and(
                input.owner === undefined ? true : b("owner", "=", input.owner),
                input.ids === undefined ? true : b("id", "in", input.ids),
                input.name === undefined ? true : b("name", "=", input.name),
                input.slug === undefined ? true : b("slug", "=", input.slug),
              ),
            orderBy: ["id", "asc"],
          }),
        );
        return yield* Effect.forEach(rows, ({ deployment: version, ...app }) =>
          projectedApp({ app, version }),
        );
      }).pipe(Effect.withSpan("sdk.apps.list")),
    rename: (input: Parameters<Executor["apps"]["rename"]>[0]) =>
      transaction(db, (tx) =>
        Effect.gen(function* () {
          const app = yield* lockApp(tx, input);
          const taken = yield* query(() =>
            tx.findFirst("apps", {
              where: (b) => b.and(b("owner", "=", app.owner), b("name", "=", input.name)),
            }),
          );
          if (taken !== null && taken.id !== app.id)
            return yield* new AppNameTaken({ owner: app.owner, name: input.name });
          const renamed = { ...app, name: input.name, slug: appSlug(input.name) };
          yield* tx
            .updateMany("apps", {
              where: (b) => b("id", "=", app.id),
              set: { name: renamed.name, slug: renamed.slug },
            })
            .pipe(Effect.mapError(appWriteFailure(renamed)));
          return yield* project(tx, renamed);
        }),
      ).pipe(Effect.withSpan("sdk.apps.rename")),
    remove: (input: Parameters<Executor["apps"]["remove"]>[0]) => remove(input),
    removeChecked: <E>(
      input: Parameters<Executor["apps"]["remove"]>[0],
      beforeWrite: (app: AppBeforeWrite) => Effect.Effect<void, E>,
    ) => remove(input, beforeWrite),
    deployChecked: <E>(
      input: Parameters<Executor["apps"]["deployChecked"]>[0],
      beforeWrite: (app: AppBeforeWrite, files: SourceFiles) => Effect.Effect<void, E>,
    ) => deploy(input, null, undefined, undefined, undefined, beforeWrite),
    copyChecked: <E>(
      input: Parameters<Executor["apps"]["copy"]>[0],
      beforeWrite: (app: AppBeforeWrite) => Effect.Effect<void, E>,
    ) => copy(input, undefined, beforeWrite),
    activate: (input: Parameters<Executor["apps"]["activate"]>[0]) =>
      transaction(db, (tx) =>
        Effect.gen(function* () {
          const app = yield* lockApp(tx, input);
          if (input.expectedVersion !== undefined && app.activeVersion !== input.expectedVersion) {
            return yield* Effect.fail(
              new AppVersionChanged({
                app: app.id,
                expected: input.expectedVersion,
                current: app.activeVersion,
              }),
            );
          }
          const version = yield* storedVersion(tx, app, input.version);
          yield* query(() =>
            tx.updateMany("apps", {
              where: (b) => b("id", "=", app.id),
              set: {
                activeDeployment: version.id,
                deploySequence: app.deploySequence + 1,
                activatedSequence: app.deploySequence + 1,
              },
            }),
          );
          yield* webhookSourcesPending(tx, app.id);
          return {
            ...Struct.omit(app, ["deploySequence", "activatedSequence"]),
            activeVersion: version.id,
            requirements: version.requirements,
          };
        }),
      ).pipe(Effect.withSpan("sdk.apps.activate")),
    versions: (input: Parameters<Executor["apps"]["versions"]>[0]) =>
      transaction(db, (tx) =>
        Effect.gen(function* () {
          const app = yield* storedApp(tx, input);
          const rows = yield* query(() =>
            tx.findMany("deployments", {
              select: ["id", "code", "owner", "createdAt", "fileCount"],
              where: (b) =>
                b.and(
                  b("code", "=", app.code),
                  input.versionOwner === undefined ? true : b("owner", "=", input.versionOwner),
                ),
              orderBy: ["createdAt", "desc"],
            }),
          );
          const decoded = yield* Schema.decodeUnknownEffect(Schema.Array(VersionSummary))(
            rows,
          ).pipe(Effect.mapError(() => new StorageError()));
          return decoded
            .toSorted(
              (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id),
            )
            .map((version): VersionSummary => ({
              id: version.id,
              code: version.code,
              owner: version.owner,
              createdAt: version.createdAt,
              fileCount: version.fileCount,
            }));
        }),
      ).pipe(Effect.withSpan("sdk.apps.deployments")),
    version: (input: Parameters<Executor["apps"]["version"]>[0]) =>
      Effect.gen(function* () {
        const app = yield* storedApp(db, input);
        const version = yield* storedVersion(db, app, input.version, input.versionOwner);
        return yield* Schema.decodeUnknownEffect(RetainedVersion)(version).pipe(
          Effect.mapError(() => new StorageError()),
        );
      }).pipe(Effect.withSpan("sdk.apps.deployment")),
    source: (input: Parameters<Executor["apps"]["source"]>[0]) =>
      transaction(db, (tx) =>
        Effect.gen(function* () {
          const app = yield* storedApp(tx, input);
          return yield* storedVersion(tx, app, input.version, input.versionOwner);
        }),
      ).pipe(
        Effect.flatMap((version) =>
          readVersionSource(blobs, version.id).pipe(
            Effect.map((files) => Version.make({ ...version, files })),
            Effect.mapError(() => new StorageError()),
          ),
        ),
        Effect.withSpan("sdk.apps.source"),
      ),
  };
};
