import { Clock, Effect, Option, Result, Schema } from "effect";
import type { AppBeforeWrite, Executor } from "../contracts/executor.ts";
import {
  PackageManifest,
  PublishingManifest,
  PackageName,
  Publication,
  PublicationIssue,
  PublicationReadiness,
  PublicationSnapshot,
  RegistryError,
  packageLabel,
  packageScope,
  publicPackageName,
  type PublicListingIcons,
  type PublicationReference,
  type Registry,
  type RegistryOptions,
  type RegistryStorage,
  type StoredPublication,
} from "../contracts/registry.ts";
import { JsonObject, type OwnerId } from "../contracts/shared.ts";
import type { AppCopySnapshot } from "../contracts/apps.ts";
import {
  SourceFiles,
  isPublicSourcePath,
  sourceFileBytes,
  sourceText,
  type AppSourceStorage,
} from "../contracts/source.ts";
import type { Query } from "./database.ts";
import { storedApp } from "./apps.ts";
import { initializeAppRepository } from "./initial-source.ts";
import { listingIcon } from "./listing-icon.ts";
import type { BlobStorage } from "../contracts/blobs.ts";

const invalid = (reason: typeof PublicationIssue.Type.reason, name: string | null = null) =>
  new PublicationIssue({ reason, name });

const publicationSource = <M extends PackageManifest>(
  files: SourceFiles,
  manifest: Schema.Codec<M, unknown>,
) =>
  Effect.gen(function* () {
    const code = files.filter((file) => !isPublicSourcePath(file.path));
    if (
      code.length > 512 ||
      code.reduce((size, file) => size + sourceFileBytes(file), 0) > 4 * 1024 * 1024
    )
      return yield* invalid("limit");
    if (
      files.some((file) =>
        /(^|\/)(?:\.git|node_modules|\.env(?:\..*)?|\.npmrc|\.executor)(?:\/|$)/.test(file.path),
      )
    )
      return yield* invalid("invalid-source");
    const content = sourceText(files, "package.json");
    if (content === undefined) return yield* invalid("missing-manifest");
    const document = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(JsonObject))(
      content,
    ).pipe(Effect.mapError(() => invalid("invalid-json")));
    const name = document.name;
    if (name === undefined || name === "") return yield* invalid("missing-name");
    if (typeof name !== "string") return yield* invalid("invalid-name");
    if (!Schema.is(PackageName)(name))
      return yield* invalid(
        /^[a-z0-9][a-z0-9-]{0,62}$/.test(name) ? "unscoped-name" : "invalid-name",
        name,
      );
    return yield* Schema.decodeUnknownEffect(manifest)(document).pipe(
      Effect.mapError(() => invalid("invalid-metadata", name)),
    );
  });

const publicationFailure = (issue: PublicationIssue): RegistryError => {
  switch (issue.reason) {
    case "forbidden-scope":
      return new RegistryError({ reason: "forbidden" });
    case "name-taken":
      return new RegistryError({ reason: "conflict" });
    case "limit":
    case "invalid-source":
      return new RegistryError({ reason: issue.reason });
    case "missing-manifest":
    case "invalid-json":
    case "missing-name":
    case "unscoped-name":
    case "invalid-name":
    case "invalid-metadata":
      return new RegistryError({ reason: "invalid-manifest" });
  }
};

const storedRegistry = (
  storage: RegistryStorage,
  sources: AppSourceStorage,
  origin: string,
): Registry => {
  const selected = (name: string, commit: string) =>
    Effect.gen(function* () {
      const row = yield* storage.get(name);
      if (row.publication.commit !== commit) return yield* new RegistryError({ reason: "changed" });
      return row;
    });
  const read = (source: StoredPublication["source"]) => (path: string) =>
    sources
      .file(source, path)
      .pipe(
        Effect.mapError((error) =>
          error.reason === "not-found"
            ? new RegistryError({ reason: "not-found" })
            : new RegistryError({ reason: "storage" }),
        ),
      );
  return {
    origin,
    list: storage.list,
    snapshot: (name, commit) =>
      storage.snapshot !== undefined
        ? storage.snapshot(name, commit)
        : Effect.gen(function* () {
            const row = yield* selected(name, commit);
            const files = yield* sources
              .read(row.source)
              .pipe(Effect.mapError(() => new RegistryError({ reason: "storage" })));
            return PublicationSnapshot.make({ publication: row.publication, files });
          }),
    file: (name, commit, path) =>
      storage.file !== undefined
        ? storage.file(name, commit, path)
        : selected(name, commit).pipe(Effect.flatMap((row) => read(row.source)(path))),
    files: (name, commit) =>
      storage.file !== undefined
        ? Effect.succeed((path: string) => storage.file!(name, commit, path))
        : selected(name, commit).pipe(Effect.map((row) => read(row.source))),
    icon: (name, commit) =>
      storage.icon !== undefined
        ? storage.icon(name, commit)
        : selected(name, commit).pipe(
            Effect.flatMap((row) =>
              row.icon === undefined
                ? Effect.fail(new RegistryError({ reason: "not-found" }))
                : Effect.succeed(row.icon),
            ),
          ),
  };
};

export const resolvePublication = (
  registry: Registry,
  input: PublicationReference,
): Effect.Effect<AppCopySnapshot, RegistryError> =>
  Effect.gen(function* () {
    const snapshot = yield* registry.snapshot(input.package, input.commit);
    if (snapshot.publication.name !== input.package || snapshot.publication.commit !== input.commit)
      return yield* new RegistryError({ reason: "changed" });
    const manifest = yield* publicationSource(snapshot.files, PackageManifest).pipe(
      Effect.mapError(publicationFailure),
    );
    if (packageLabel(manifest.name) !== packageLabel(input.package))
      return yield* new RegistryError({ reason: "invalid-source" });
    return {
      files: snapshot.files,
      origin: {
        reference: new URL(
          `/api/registry/source?name=${encodeURIComponent(input.package)}&commit=${encodeURIComponent(input.commit)}`,
          registry.origin,
        ).href,
        name: input.package,
        commit: input.commit,
      },
      activation: "deploy",
    };
  });

const unsupported = () => new RegistryError({ reason: "unsupported" });

export const makeRegistry = (
  options: RegistryOptions,
  origin: string,
  db: Query,
  sources: AppSourceStorage,
  blobs: BlobStorage,
): {
  readonly reads: Registry;
  readonly registry: Executor["registry"];
  readonly publications: Executor["publications"];
  readonly listingIcons: PublicListingIcons;
} => {
  const stored = "storage" in options ? options.storage : undefined;
  const reads: Registry =
    stored === undefined ? (options as Registry) : storedRegistry(stored, sources, origin);
  const registry: Executor["registry"] = {
    list: (input = {}) => reads.list(input.name),
    snapshot: (input) => reads.snapshot(input.name, input.commit),
    file: (input) => reads.file(input.name, input.commit, input.path),
    icon: (input) => reads.icon(input.name, input.commit),
  };
  if (stored === undefined)
    return {
      reads,
      registry,
      publications: {
        status: () => Effect.succeed({ publishing: false, origin: reads.origin }),
        preview: () => Effect.fail(unsupported()),
        publish: () => Effect.fail(unsupported()),
        publishChecked: () => Effect.fail(unsupported()),
        owned: () => Effect.succeed([]),
        unpublish: () => Effect.fail(unsupported()),
      },
      listingIcons: {
        missing: Effect.succeed([]),
        all: Effect.succeed([]),
        record: () => Effect.fail(unsupported()),
        resolveForApp: () => Effect.succeed(undefined),
        snapshotForMigration: () => Effect.succeed(null),
        readRevisionFile: () => Effect.fail(unsupported()),
      },
    };
  const storage = stored;
  const listing = (name: string) =>
    storage.get(name).pipe(
      Effect.map(Option.some),
      Effect.catchTag("RegistryError", (error) =>
        error.reason === "not-found" ? Effect.succeed(Option.none()) : Effect.fail(error),
      ),
    );
  const validate = (input: {
    readonly owner: Parameters<Executor["publications"]["publish"]>[0]["owner"];
    readonly namespace: string;
    readonly app: Parameters<Executor["publications"]["publish"]>[0]["app"];
    readonly files: SourceFiles;
  }) =>
    Effect.gen(function* () {
      const manifest = yield* publicationSource(input.files, PublishingManifest);
      const scope = packageScope(manifest.name);
      if (scope !== input.namespace) {
        const allowed =
          storage.allowsScope !== undefined &&
          (yield* storage.allowsScope(input.owner, scope).pipe(Effect.orElseSucceed(() => false)));
        if (!allowed)
          return yield* new PublicationIssue({ reason: "forbidden-scope", name: manifest.name });
      }
      const existing = yield* listing(manifest.name);
      if (Option.isSome(existing) && existing.value.app !== input.app)
        return yield* new PublicationIssue({ reason: "name-taken", name: manifest.name });
      return manifest;
    });
  const publish = <E = never>(
    input: Parameters<Executor["publications"]["publish"]>[0],
    beforeWrite?: (app: AppBeforeWrite) => Effect.Effect<void, E>,
  ) =>
    Effect.gen(function* () {
      const app = yield* storedApp(db, input);
      if (beforeWrite !== undefined) yield* beforeWrite(app);
      const files = yield* sources
        .read({ code: app.code, commit: input.commit })
        .pipe(Effect.mapError(() => new RegistryError({ reason: "invalid-source" })));
      const manifest = yield* validate({ ...input, files }).pipe(
        Effect.catchTag("PublicationIssue", (issue) => Effect.fail(publicationFailure(issue))),
      );
      const source = yield* sources
        .retain(app.code, files, input.commit)
        .pipe(Effect.mapError(() => new RegistryError({ reason: "storage" })));
      const icon = yield* listingIcon(db, blobs, app.code, input.commit, files).pipe(
        Effect.mapError(() => new RegistryError({ reason: "storage" })),
      );
      const title = manifest.executor?.title;
      return yield* storage.publish({
        name: manifest.name,
        owner: input.owner,
        app: app.id,
        source,
        ...(icon === undefined ? {} : { icon }),
        publication: Publication.make({
          name: manifest.name,
          commit: input.commit,
          description: manifest.description ?? "",
          publishedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
          ...(title === undefined ? {} : { title }),
        }),
      });
    }).pipe(Effect.withSpan("sdk.publications.publish"));
  const listingIcons: PublicListingIcons = {
    missing: Effect.gen(function* () {
      const missing: Array<{ readonly name: PackageName; readonly owner: OwnerId }> = [];
      for (const { name } of yield* storage.list()) {
        const row = yield* listing(name);
        if (Option.isSome(row) && row.value.icon === undefined)
          missing.push({ name, owner: row.value.owner });
      }
      return missing;
    }),
    all: Effect.gen(function* () {
      const rows: Array<{ readonly name: PackageName; readonly owner: OwnerId }> = [];
      for (const { name } of yield* storage.list()) {
        const row = yield* listing(name);
        if (Option.isSome(row)) rows.push({ name, owner: row.value.owner });
      }
      return rows;
    }),
    record: (name, apply) =>
      Effect.gen(function* () {
        const found = yield* listing(name);
        if (Option.isNone(found)) return "changed" as const;
        const row = found.value;
        if (row.icon !== undefined) return "unchanged" as const;
        const icon = yield* sources.read(row.source).pipe(
          Effect.flatMap((files) =>
            listingIcon(db, blobs, row.source.code, row.publication.commit, files),
          ),
          Effect.mapError(() => new RegistryError({ reason: "storage" })),
        );
        if (icon === undefined) return "no_icon" as const;
        if (!apply) return "would_record" as const;
        return yield* storage.recordIcon({
          owner: row.owner,
          name,
          commit: row.publication.commit,
          icon,
        });
      }),
    resolveForApp: (input) =>
      Effect.gen(function* () {
        const app = yield* storedApp(db, { owner: input.owner, app: input.app }).pipe(
          Effect.mapError(() => new RegistryError({ reason: "not-found" })),
        );
        return yield* listingIcon(db, blobs, app.code, input.commit, input.files).pipe(
          Effect.mapError(() => new RegistryError({ reason: "storage" })),
        );
      }),
    snapshotForMigration: (name) =>
      Effect.gen(function* () {
        const found = yield* listing(name);
        if (Option.isNone(found)) return null;
        const row = found.value;
        const files = yield* sources
          .read(row.source)
          .pipe(Effect.mapError(() => new RegistryError({ reason: "storage" })));
        const icon =
          row.icon ??
          (yield* listingIcon(db, blobs, row.source.code, row.publication.commit, files).pipe(
            Effect.mapError(() => new RegistryError({ reason: "storage" })),
          ));
        return { listing: row, files, icon };
      }),
    readRevisionFile: (input) =>
      Effect.gen(function* () {
        const app = yield* storedApp(db, input).pipe(
          Effect.mapError(() => new RegistryError({ reason: "not-found" })),
        );
        return yield* sources
          .file({ code: app.code, commit: input.commit }, input.path)
          .pipe(
            Effect.mapError((error) =>
              error.reason === "not-found"
                ? new RegistryError({ reason: "not-found" })
                : new RegistryError({ reason: "storage" }),
            ),
          );
      }),
  };
  return {
    reads,
    registry,
    listingIcons,
    publications: {
      status: () => Effect.succeed({ publishing: true, origin: reads.origin }),
      preview: (input) =>
        Effect.gen(function* () {
          const app = yield* storedApp(db, input);
          const files =
            input.files ??
            (yield* Effect.gen(function* () {
              const initialized = yield* initializeAppRepository(db, sources, blobs, app);
              const workspace = Option.isSome(initialized)
                ? initialized.value
                : yield* sources.workspace(app.code);
              if (workspace === null) return yield* new RegistryError({ reason: "not-found" });
              return workspace.files;
            }));
          const checked = yield* validate({ ...input, files }).pipe(Effect.result);
          if (Result.isSuccess(checked))
            return PublicationReadiness.make({ status: "ready", manifest: checked.success });
          if (!Schema.is(PublicationIssue)(checked.failure))
            return yield* Effect.fail(checked.failure);
          const initial = publicPackageName(
            input.namespace,
            checked.failure.reason === "forbidden-scope" && checked.failure.name !== null
              ? checked.failure.name
              : app.name,
          );
          const suggested =
            checked.failure.reason === "name-taken" &&
            Option.isSome(initial) &&
            initial.value === checked.failure.name
              ? publicPackageName(input.namespace, `${app.name} copy`)
              : initial;
          return PublicationReadiness.make({
            status: "blocked",
            issue: checked.failure,
            suggestedName: Option.getOrNull(suggested),
          });
        }).pipe(Effect.withSpan("sdk.publications.preview")),
      publish: (input) => publish(input),
      publishChecked: <E>(
        input: Parameters<Executor["publications"]["publish"]>[0],
        beforeWrite: (app: AppBeforeWrite) => Effect.Effect<void, E>,
      ) => publish(input, beforeWrite),
      owned: (input) => storage.owned(input.owner),
      unpublish: (input) =>
        storage.unpublish(input.owner, input.package).pipe(Effect.as({ name: input.package })),
    },
  };
};
