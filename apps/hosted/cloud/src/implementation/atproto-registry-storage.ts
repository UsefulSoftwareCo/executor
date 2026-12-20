import {
  BundleError,
  decodeDataUriIcon,
  packBundle,
  SemVer,
  sourceFileBytes,
  unpackBundle,
  VersionManifest,
  type ExploreListing,
  type PackageRegistry,
  type PackageRegistryError,
} from "@executor-js/app-atproto";
import {
  AppCodeId,
  AppId,
  isPublicSourcePath,
  JsonObject,
  PackageName,
  packageScope,
  Publication,
  PublicationIcon,
  PublicationSnapshot,
  RegistryError,
  SourceFiles,
  sourceText,
  type ListingPreviewFile,
  type OwnerId,
  type RegistryStorage,
  type RepositoryBackend,
  type SourceFile,
  type StoredPublication,
} from "@executor-js/sdk/core";
import { Effect, Option, Schema } from "effect";
import { Base64 } from "effect/encoding";

const fallbackCommit = "0".repeat(40);
const defaultVersion = "0.1.0" as SemVer;

const bytesToBase64 = (bytes: Uint8Array) => {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
};

const mapRegistryError = (error: PackageRegistryError): RegistryError => {
  switch (error.reason) {
    case "not-found":
    case "yanked":
      return new RegistryError({ reason: "not-found" });
    case "forbidden":
      return new RegistryError({ reason: "forbidden" });
    case "version-exists":
      return new RegistryError({ reason: "conflict" });
    case "invalid-manifest":
      return new RegistryError({ reason: "invalid-manifest" });
    case "skill-listing-limit":
      return new RegistryError({ reason: error.reason, skillLimit: error.skillLimit });
    case "version-record-too-large":
      return new RegistryError({ reason: "version-record-too-large" });
    case "invalid-source":
      return new RegistryError({ reason: "invalid-source" });
    default:
      return new RegistryError({ reason: "storage" });
  }
};

const toPublication = (listing: ExploreListing): Publication =>
  Publication.make({
    name: listing.name,
    commit: listing.commit ?? fallbackCommit,
    description: listing.description,
    publishedAt: listing.publishedAt,
    ...(listing.title === undefined ? {} : { title: listing.title }),
  });

const decodeUtf8Strict = (bytes: Uint8Array): string | undefined => {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
};

const bundleFilesToSource = (
  files: ReadonlyArray<{ readonly path: string; readonly bytes: Uint8Array }>,
): Effect.Effect<SourceFiles, RegistryError> =>
  Schema.decodeUnknownEffect(SourceFiles)(
    files.map((file): SourceFile => {
      const text = decodeUtf8Strict(file.bytes);
      if (text !== undefined && (!isPublicSourcePath(file.path) || file.bytes.length <= 262_144)) {
        return { path: file.path, content: text };
      }
      return {
        path: file.path,
        content: Base64.encode(file.bytes),
        encoding: "base64",
      };
    }),
  ).pipe(Effect.mapError(() => new RegistryError({ reason: "storage" })));

const nextPatchVersion = (versions: ReadonlyArray<SemVer>): SemVer => {
  if (versions.length === 0) return defaultVersion;
  const highest = versions[0]!;
  const core = highest.split("-")[0] ?? "0.1.0";
  const parts = core.split(".").map((n) => Number.parseInt(n, 10));
  const major = Number.isFinite(parts[0]) ? parts[0]! : 0;
  const minor = Number.isFinite(parts[1]) ? parts[1]! : 1;
  const patch = Number.isFinite(parts[2]) ? parts[2]! : 0;
  const taken = new Set(versions);
  let next = patch + 1;
  while (taken.has(`${major}.${minor}.${next}` as SemVer)) next += 1;
  return `${major}.${minor}.${next}` as SemVer;
};

const manifestForPublish = (
  files: SourceFiles,
  name: PackageName,
  publication: Publication,
  chosenVersion: SemVer,
) => {
  const raw = sourceText(files, "package.json");
  const parsed =
    raw === undefined
      ? Option.none()
      : Schema.decodeUnknownOption(Schema.fromJsonString(JsonObject))(raw);
  const doc = Option.isSome(parsed) ? parsed.value : {};
  const description =
    publication.description.trim() !== ""
      ? publication.description.slice(0, 2000)
      : typeof doc.description === "string" && doc.description.trim() !== ""
        ? doc.description.slice(0, 2000)
        : undefined;
  const rawLicense = typeof doc.license === "string" ? doc.license.trim() : "";
  const license = rawLicense !== "" ? rawLicense.slice(0, 200) : undefined;
  const rawDeps =
    typeof doc.dependencies === "object" &&
    doc.dependencies !== null &&
    !Array.isArray(doc.dependencies)
      ? Object.fromEntries(
          Object.entries(doc.dependencies).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          ),
        )
      : undefined;
  const title = publication.title?.trim();
  return Schema.decodeUnknownEffect(VersionManifest)({
    name,
    version: chosenVersion,
    ...(description === undefined ? {} : { description }),
    ...(license === undefined ? {} : { license }),
    ...(rawDeps === undefined || Object.keys(rawDeps).length === 0
      ? {}
      : { dependencies: rawDeps }),
    ...(title === undefined || title === "" ? {} : { executor: { title: title.slice(0, 120) } }),
  }).pipe(Effect.mapError(() => new RegistryError({ reason: "invalid-manifest" })));
};

const declaredSemVer = (files: SourceFiles): SemVer | undefined => {
  const raw = sourceText(files, "package.json");
  if (raw === undefined) return undefined;
  const parsed = Schema.decodeUnknownOption(Schema.fromJsonString(JsonObject))(raw);
  if (Option.isNone(parsed)) return undefined;
  const value = parsed.value.version;
  return typeof value === "string" && Schema.is(SemVer)(value.trim())
    ? (value.trim() as SemVer)
    : undefined;
};

export const makeAtprotoRegistryStorage = (
  registry: PackageRegistry,
  sources: Pick<RepositoryBackend, "read" | "file">,
): RegistryStorage => {
  const resolveActive = (name: string, commit: string) =>
    Effect.gen(function* () {
      if (!Schema.is(PackageName)(name)) return yield* new RegistryError({ reason: "not-found" });
      const resolved = yield* registry
        .resolve({ name }, null)
        .pipe(Effect.mapError(mapRegistryError));
      const resolvedCommit = resolved.source?.commit ?? fallbackCommit;
      if (resolvedCommit !== commit) return yield* new RegistryError({ reason: "changed" });
      return resolved;
    });

  return {
    list: (name?: string) =>
      registry.explore(name).pipe(
        Effect.map((items) => items.map(toPublication)),
        Effect.mapError(mapRegistryError),
      ),
    owned: (owner: OwnerId) =>
      Effect.gen(function* () {
        const ownedPackages = yield* registry.owned(owner).pipe(Effect.mapError(mapRegistryError));
        const did = ownedPackages[0]?.did;
        if (did === undefined) return [];
        const explored = yield* registry.explore().pipe(Effect.mapError(mapRegistryError));
        return explored.filter((item) => item.did === did).map(toPublication);
      }),
    get: (name: string) =>
      Effect.gen(function* () {
        if (!Schema.is(PackageName)(name)) return yield* new RegistryError({ reason: "not-found" });
        const ownerInfo = yield* registry
          .packageOwner(name)
          .pipe(Effect.mapError(mapRegistryError));
        if (ownerInfo === null) return yield* new RegistryError({ reason: "not-found" });
        const explored = yield* registry.explore(name).pipe(Effect.mapError(mapRegistryError));
        const found = explored.find((item) => item.name === name) ?? explored[0];
        if (found === undefined) return yield* new RegistryError({ reason: "not-found" });
        const publication = toPublication(found);
        return {
          name: found.name,
          owner: ownerInfo.owner,
          app: ownerInfo.app ?? AppId.make("app_unknown"),
          publication,
          source: { code: AppCodeId.make("code_atproto"), commit: publication.commit },
        } satisfies StoredPublication;
      }),
    snapshot: (name: string, commit: string) =>
      Effect.gen(function* () {
        const resolved = yield* resolveActive(name, commit);
        const bytes = yield* registry
          .bundle(resolved.did, resolved.bundle.cid, null)
          .pipe(Effect.mapError(mapRegistryError));
        const unpacked = yield* unpackBundle(bytes).pipe(
          Effect.mapError(() => new RegistryError({ reason: "storage" })),
        );
        const files = yield* bundleFilesToSource(unpacked);
        const title = resolved.manifest.executor?.title;
        return PublicationSnapshot.make({
          publication: Publication.make({
            name: resolved.name,
            commit: resolved.source?.commit ?? fallbackCommit,
            description: resolved.manifest.description ?? "",
            publishedAt: resolved.publishedAt,
            ...(title === undefined ? {} : { title }),
          }),
          files,
        });
      }),
    file: (name: string, commit: string, path: string) =>
      Effect.gen(function* () {
        const resolved = yield* resolveActive(name, commit);
        const bytes = yield* registry
          .bundle(resolved.did, resolved.bundle.cid, null)
          .pipe(Effect.mapError(mapRegistryError));
        const unpacked = yield* unpackBundle(bytes).pipe(
          Effect.mapError(() => new RegistryError({ reason: "storage" })),
        );
        const entry = unpacked.find((item) => item.path === path);
        if (entry === undefined) return yield* new RegistryError({ reason: "not-found" });
        return entry.bytes;
      }),
    icon: (name: string, commit: string) =>
      Effect.gen(function* () {
        const resolved = yield* resolveActive(name, commit);
        if (resolved.icon === undefined) return yield* new RegistryError({ reason: "not-found" });
        const bytes = yield* registry
          .bundle(resolved.did, resolved.icon.cid, null)
          .pipe(Effect.mapError(mapRegistryError));
        return PublicationIcon.make({
          src: `data:${resolved.icon.mimeType};base64,${bytesToBase64(bytes)}`,
        });
      }),
    publish: (
      input: StoredPublication,
      options?: { readonly preview?: ReadonlyArray<ListingPreviewFile> },
    ) =>
      Effect.gen(function* () {
        const preview = options?.preview;
        const { files } = yield* sources
          .read(input.source.code, input.source.commit)
          .pipe(Effect.mapError(() => new RegistryError({ reason: "invalid-source" })));
        const packedFiles = yield* Effect.forEach(files, (file) =>
          sourceFileBytes(file, (path) =>
            sources
              .file(input.source.code, input.source.commit, path)
              .pipe(Effect.mapError(() => new BundleError({ reason: "invalid-format" }))),
          ).pipe(
            Effect.map((bytes) => ({ path: file.path, bytes })),
            Effect.mapError(() => new RegistryError({ reason: "invalid-source" })),
          ),
        );
        const bundle = yield* packBundle(packedFiles).pipe(
          Effect.mapError(() => new RegistryError({ reason: "invalid-source" })),
        );
        const handle = packageScope(input.name);
        const existingOwner = yield* registry
          .packageOwner(input.name)
          .pipe(Effect.mapError(mapRegistryError));
        if (
          existingOwner !== null &&
          (existingOwner.owner !== input.owner ||
            (existingOwner.app !== null && existingOwner.app !== input.app))
        )
          return yield* new RegistryError({ reason: "conflict" });
        const existingView = yield* registry.packageView(input.name, input.owner).pipe(
          Effect.map(Option.some),
          Effect.catchTag("PackageRegistryError", (error) =>
            error.reason === "not-found"
              ? Effect.succeed(Option.none())
              : Effect.fail(mapRegistryError(error)),
          ),
        );
        if (Option.isSome(existingView)) {
          const latest = existingView.value.versions[0];
          if (latest !== undefined && latest.integrity === bundle.integrity) {
            const attachPreview =
              preview !== undefined && preview.length > 0
                ? yield* registry
                    .resolve(
                      { name: input.name, version: latest.version },
                      { owner: input.owner, privateBundleUrl: () => "" },
                    )
                    .pipe(
                      Effect.map((resolved) => resolved.preview === undefined),
                      Effect.catch(() => Effect.succeed(false)),
                    )
                : false;
            if (!attachPreview) {
              if (latest.labels.includes("yanked")) {
                yield* registry
                  .label({ owner: input.owner, privateBundleUrl: () => "" }, handle, {
                    package: input.name,
                    version: latest.version,
                    label: "yanked",
                    negate: true,
                  })
                  .pipe(Effect.mapError(mapRegistryError));
              }
              return Publication.make({
                ...input.publication,
                publishedAt: latest.publishedAt,
              });
            }
          }
        }
        const existingVersions = Option.isSome(existingView)
          ? existingView.value.versions.map((v) => v.version)
          : [];
        const declared = declaredSemVer(files);
        const chosenVersion =
          declared !== undefined && !existingVersions.includes(declared)
            ? declared
            : nextPatchVersion(existingVersions);
        const manifest = yield* manifestForPublish(
          files,
          input.name,
          input.publication,
          chosenVersion,
        );
        const icon = input.icon === undefined ? undefined : decodeDataUriIcon(input.icon.src);
        const published = yield* registry
          .publish({
            owner: input.owner,
            app: input.app,
            privateBundleUrl: () => "",
            handle,
            name: input.name,
            manifest,
            files: packedFiles,
            ...(icon === undefined ? {} : { icon }),
            ...(preview === undefined || preview.length === 0 ? {} : { preview }),
            commit: input.publication.commit,
            visibility: "public",
          })
          .pipe(Effect.mapError(mapRegistryError));
        return Publication.make({
          ...input.publication,
          publishedAt: published.publishedAt,
        });
      }),
    unpublish: (owner: OwnerId, name: string) =>
      Effect.gen(function* () {
        if (!Schema.is(PackageName)(name)) return yield* new RegistryError({ reason: "not-found" });
        const ownerInfo = yield* registry
          .packageOwner(name)
          .pipe(Effect.mapError(mapRegistryError));
        if (ownerInfo === null) return yield* new RegistryError({ reason: "not-found" });
        if (ownerInfo.owner !== owner) return yield* new RegistryError({ reason: "forbidden" });
        const view = yield* registry
          .packageView(name, owner)
          .pipe(Effect.mapError(mapRegistryError));
        const activeVersions = view.versions.filter((v) => !v.labels.includes("yanked"));
        if (activeVersions.length === 0) return yield* new RegistryError({ reason: "not-found" });
        const handle = packageScope(name);
        for (const version of activeVersions) {
          yield* registry
            .label({ owner, privateBundleUrl: () => "" }, handle, {
              package: name,
              version: version.version,
              label: "yanked",
              reason: "Unpublished",
            })
            .pipe(Effect.mapError(mapRegistryError));
        }
      }),
    allowsScope: (owner: OwnerId, scope: string) =>
      registry.publisherIdentity(owner).pipe(
        Effect.map(
          (identity) => identity.defaultHandle === scope || identity.customHandle === scope,
        ),
        Effect.mapError(mapRegistryError),
      ),
    nextVersion: (
      name: PackageName,
      owner: OwnerId,
      declared: string | undefined,
      commit: string | undefined,
    ) =>
      Effect.gen(function* () {
        const view = yield* registry.packageView(name, owner).pipe(
          Effect.map(Option.some),
          Effect.catchTag("PackageRegistryError", (error) =>
            error.reason === "not-found"
              ? Effect.succeed(Option.none())
              : Effect.fail(mapRegistryError(error)),
          ),
        );
        if (Option.isNone(view)) {
          return declared !== undefined && Schema.is(SemVer)(declared) ? declared : defaultVersion;
        }
        const latest = view.value.versions[0];
        if (latest !== undefined && commit !== undefined) {
          const current = yield* registry
            .resolve({ name, version: latest.version }, { owner, privateBundleUrl: () => "" })
            .pipe(
              Effect.map((resolved) =>
                resolved.source?.commit === commit ? resolved.version : undefined,
              ),
              Effect.catch(() => Effect.succeed(undefined)),
            );
          if (current !== undefined) return current;
        }
        const existing = view.value.versions.map((v) => v.version);
        return declared !== undefined && Schema.is(SemVer)(declared) && !existing.includes(declared)
          ? declared
          : nextPatchVersion(existing);
      }),
  };
};
