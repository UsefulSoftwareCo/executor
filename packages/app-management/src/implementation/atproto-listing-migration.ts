import {
  BundleError,
  decodeDataUriIcon,
  SemVer,
  sourceFileBytes,
  VersionManifest,
  type PackageRegistry,
} from "@executor-js/app-atproto";
import {
  JsonObject,
  PackageName,
  PublicListingIconsHost,
  packageLabel,
  sourceText,
  type Executor,
  type SourceFiles,
} from "@executor-js/sdk/core";
import { Effect, Option, Schema } from "effect";
import type { DataStep, DataStepMode } from "../contracts/data-steps.ts";

export interface AtprotoListingMigrationHostServices {
  readonly executor: Executor;
  readonly packageRegistry?: PackageRegistry;
}

export const atprotoListingMigrationStepName = "15_migrate_public_listings_to_atproto";

const defaultExecutorPaths = new Set(["index.ts", "openapi.json", "package.json", "provider.ts"]);

export const isDefaultExecutorListing = (files: SourceFiles): boolean => {
  if (files.length !== defaultExecutorPaths.size) return false;
  for (const file of files) if (!defaultExecutorPaths.has(file.path)) return false;
  const index = sourceText(files, "index.ts");
  const provider = sourceText(files, "provider.ts");
  if (index === undefined || provider === undefined) return false;
  return (
    index.includes("wellKnownSkills") &&
    index.includes("/.well-known/agent-skills/index.json") &&
    provider.includes('name: "Executor"')
  );
};

const defaultMigratedVersion = "0.1.0" as typeof SemVer.Type;

const manifestForMigration = (
  files: SourceFiles,
  targetName: PackageName,
  publication: { readonly description: string; readonly title?: string | undefined },
) => {
  const raw = sourceText(files, "package.json");
  const parsed =
    raw === undefined
      ? Option.none()
      : Schema.decodeUnknownOption(Schema.fromJsonString(JsonObject))(raw);
  const doc = Option.isSome(parsed) ? parsed.value : {};
  const rawVersion = typeof doc.version === "string" ? doc.version.trim() : "";
  const version = Schema.is(SemVer)(rawVersion) ? rawVersion : defaultMigratedVersion;
  const rawDescription =
    publication.description.trim() !== ""
      ? publication.description
      : typeof doc.description === "string"
        ? doc.description
        : undefined;
  const description =
    rawDescription !== undefined && rawDescription.length > 0
      ? rawDescription.slice(0, 2000)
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
  const rawTitle =
    publication.title?.trim() ??
    (typeof doc.executor === "object" &&
    doc.executor !== null &&
    !Array.isArray(doc.executor) &&
    typeof (doc.executor as Record<string, unknown>).title === "string"
      ? ((doc.executor as Record<string, unknown>).title as string).trim()
      : "");
  const title = rawTitle !== "" ? rawTitle.slice(0, 120) : undefined;
  return Schema.decodeUnknownEffect(VersionManifest)({
    name: targetName,
    version,
    ...(description === undefined ? {} : { description }),
    ...(license === undefined ? {} : { license }),
    ...(rawDeps === undefined || Object.keys(rawDeps).length === 0
      ? {}
      : { dependencies: rawDeps }),
    ...(title === undefined ? {} : { executor: { title } }),
  });
};

export const atprotoListingMigrationStep = (
  host: AtprotoListingMigrationHostServices,
  name: string,
): DataStep<never> => {
  const icons = host.executor[PublicListingIconsHost];
  const registry = host.packageRegistry;
  return {
    name,
    retry: ["unavailable"],
    items:
      registry === undefined
        ? Effect.succeed([])
        : icons.all.pipe(
            Effect.map((listings) =>
              listings.map((item) => ({
                id: item.name,
                owner: item.owner,
                run: (mode: DataStepMode) =>
                  Effect.gen(function* () {
                    const snapshot = yield* icons.snapshotForMigration(item.name);
                    if (snapshot === null) return "missing";
                    if (isDefaultExecutorListing(snapshot.files)) return "skipped-default";
                    const label = packageLabel(item.name);
                    const owned = yield* registry.owned(item.owner);
                    if (owned.some((pkg) => packageLabel(pkg.name) === label))
                      return "already-migrated";
                    if (mode === "report") return "would-migrate";
                    const identity = yield* registry.publisherIdentity(item.owner);
                    const handle = identity.customHandle ?? identity.defaultHandle;
                    const targetName = `@${handle}/${label}`;
                    if (!Schema.is(PackageName)(targetName)) return "invalid-name";
                    const manifest = yield* manifestForMigration(
                      snapshot.files,
                      targetName,
                      snapshot.listing.publication,
                    ).pipe(Effect.mapError(() => "invalid-manifest" as const));
                    const bundleFiles = yield* Effect.forEach(snapshot.files, (file) =>
                      sourceFileBytes(file, (path) =>
                        host.executor.registry
                          .file({
                            name: item.name,
                            commit: snapshot.listing.publication.commit,
                            path,
                          })
                          .pipe(
                            Effect.mapError(() => new BundleError({ reason: "invalid-format" })),
                          ),
                      ).pipe(
                        Effect.map((bytes) => ({ path: file.path, bytes })),
                        Effect.mapError(() => "unavailable" as const),
                      ),
                    );
                    const icon =
                      snapshot.icon === undefined
                        ? undefined
                        : decodeDataUriIcon(snapshot.icon.src);
                    const publishWithHandle = (chosenHandle: string, chosenName: PackageName) =>
                      registry.publish({
                        owner: item.owner,
                        app: snapshot.listing.app,
                        privateBundleUrl: () => "",
                        handle: chosenHandle,
                        name: chosenName,
                        manifest: { ...manifest, name: chosenName },
                        files: bundleFiles,
                        ...(icon === undefined ? {} : { icon }),
                        commit: snapshot.listing.publication.commit,
                        visibility: "public",
                      });
                    yield* publishWithHandle(handle, targetName).pipe(
                      Effect.catchTag("PackageRegistryError", (error) => {
                        if (
                          identity.customHandle !== null &&
                          handle === identity.customHandle &&
                          (error.reason === "handle-mismatch" || error.reason === "network")
                        ) {
                          const fallbackName = `@${identity.defaultHandle}/${label}`;
                          if (Schema.is(PackageName)(fallbackName))
                            return publishWithHandle(identity.defaultHandle, fallbackName);
                        }
                        return Effect.fail(error);
                      }),
                    );
                    return "migrated";
                  }).pipe(
                    Effect.catch((error) => {
                      if (typeof error === "string") return Effect.succeed(error);
                      if (
                        typeof error === "object" &&
                        error !== null &&
                        "_tag" in error &&
                        error._tag === "PackageRegistryError" &&
                        "reason" in error &&
                        typeof error.reason === "string"
                      ) {
                        if (error.reason === "not-found") return Effect.succeed("missing-owner");
                        if (error.reason === "version-exists")
                          return Effect.succeed("already-migrated");
                        if (error.reason === "forbidden") return Effect.succeed("forbidden");
                        if (
                          error.reason === "invalid-manifest" ||
                          error.reason === "invalid-source" ||
                          error.reason === "invalid-handle" ||
                          error.reason === "visibility-changed"
                        )
                          return Effect.succeed("invalid-package");
                      }
                      return Effect.succeed("unavailable");
                    }),
                  ),
              })),
            ),
          ),
  };
};
