/** Public app listings identify a chosen Git revision, without package versions or dependency resolution. */
import { Effect, Option, Schema } from "effect";
import { AppIcon } from "apps/contracts";
import { ApiError } from "@executor-js/utils/api-error";
import { appSlug } from "./app-slug.ts";
import { AppId, JsonObject, OwnerId } from "./shared.ts";
import { SourceCommit, SourceFilePath, SourceFiles, SourceRevision, isTextFile } from "./source.ts";

/**
 * The hosted Executor API origin: the default public registry and the host the CLI and SDK call.
 * Clients discover sign-in from it (RFC 9728); the dashboard and MCP live on other hosts.
 */
export const hostedExecutorOrigin = "https://api.executor.sh";

/**
 * Public name inside a publishing owner's scope, such as `@acme.executor.community/notes`. The
 * scope is the owner's current one; the label after it identifies the listing within the owner.
 */
export const PackageName = Schema.String.check(
  Schema.isPattern(/^@[a-z0-9][a-z0-9.-]{0,119}\/[a-z0-9][a-z0-9-]{0,62}$/u),
);
export type PackageName = typeof PackageName.Type;
/** The scope of a package name, without its `@`. */
export const packageScope = (name: PackageName) => name.slice(1, name.indexOf("/"));
/** The label of a package name: what stays when its owner's scope changes. */
export const packageLabel = (name: PackageName) => name.slice(name.indexOf("/") + 1);
/** Public packages are published under `<slug>.executor.community`, an organization's scope. */
export const publishingDomain = "executor.community";
/** A listing's display name, such as `Flighty`, from `executor.title` in its package.json. */
export const PublicationTitle = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120));
/** Standard npm metadata remains source; name and description identify a public listing. */
export const PackageManifest = Schema.Struct({
  name: PackageName,
  description: Schema.optional(Schema.String.check(Schema.isMaxLength(2000))),
});
export type PackageManifest = typeof PackageManifest.Type;
/**
 * The manifest a new release is published from: its `executor` block may name the product it
 * shows as. Releases published before it existed are read as `PackageManifest`.
 */
export const PublishingManifest = Schema.Struct({
  ...PackageManifest.fields,
  executor: Schema.optional(Schema.Struct({ title: Schema.optional(PublicationTitle) })),
});
export type PublishingManifest = typeof PublishingManifest.Type;
/** Derive a public name from an authenticated publishing namespace and an app label. */
export const publicPackageName = (namespace: string, name: string) => {
  const label = Schema.is(PackageName)(name) ? packageLabel(name) : name;
  return Schema.decodeUnknownOption(PackageName)(`@${namespace}/${appSlug(label)}`);
};

/** A source or ownership issue that the author can repair before publishing. */
export class PublicationIssue extends Schema.TaggedError<PublicationIssue>()("PublicationIssue", {
  reason: Schema.Literals([
    "missing-manifest",
    "invalid-json",
    "missing-name",
    "unscoped-name",
    "invalid-name",
    "invalid-metadata",
    "invalid-source",
    "limit",
    "forbidden-scope",
    "name-taken",
  ]),
  name: Schema.NullOr(Schema.String),
}) {}

/** Read-only publication checks for this app and owner; publishing rechecks the same rules. */
export const PublicationReadiness = Schema.Union([
  Schema.Struct({ status: Schema.Literal("ready"), manifest: PackageManifest }),
  Schema.Struct({
    status: Schema.Literal("blocked"),
    issue: PublicationIssue,
    suggestedName: Schema.NullOr(PackageName),
  }),
]);
export type PublicationReadiness = typeof PublicationReadiness.Type;

/**
 * One current public listing. The commit is the author's selected Git revision. The title is the
 * package's `executor.title` at that commit; listings published before titles were kept have none.
 */
export const Publication = Schema.Struct({
  name: PackageName,
  commit: SourceCommit,
  description: Schema.String,
  publishedAt: Schema.String,
  title: Schema.optional(PublicationTitle),
});
export type Publication = typeof Publication.Type;
/**
 * The image a listing shows for itself: an icon the app declared on `defineApp`, recorded from
 * its build of the published commit, or from a build of the same code when that commit only
 * changed the listing's words. Kept out of `Publication` so listing every app stays small.
 */
export const PublicationIcon = Schema.Struct({
  src: AppIcon.fields.src.check(Schema.isPattern(/^data:image\//u)),
});
export type PublicationIcon = typeof PublicationIcon.Type;
/**
 * How many of an app's newest builds publishing compares with a published commit that was never
 * built. A build's code matches when it differs only in the listing's own words: the root
 * README.md and package.json's `name`, `description` and `executor.title`. Each comparison reads
 * one build's retained source.
 */
export const listingIconBuilds = 10;
/**
 * The icon a listing keeps from its app's declared icons: one drawn for a light background, else
 * one for any background, as an inline image. Icons given only by URL are not kept.
 */
export const publicationIcon = (
  icons: ReadonlyArray<AppIcon> | undefined,
): PublicationIcon | undefined => {
  const inline = (icons ?? []).filter((icon) => icon.src.startsWith("data:"));
  const chosen =
    inline.find((icon) => icon.theme === "light") ??
    inline.find((icon) => icon.theme === undefined);
  return chosen === undefined ? undefined : { src: chosen.src };
};
/** A complete source copy, with no private Git history, credentials, or app data. */
export const PublicationSnapshot = Schema.Struct({ publication: Publication, files: SourceFiles });
export type PublicationSnapshot = typeof PublicationSnapshot.Type;
/** Public copies identify the exact revision the user reviewed. */
export const PublicationReference = Schema.Struct({
  package: PackageName,
  commit: SourceCommit,
});
export type PublicationReference = typeof PublicationReference.Type;
const registryFailures = {
  "not-found": "The public app listing or its selected commit does not exist.",
  forbidden: "This package name is not in the publisher's current scope.",
  conflict: "Another app already publishes this package name.",
  changed:
    "The public listing changed since its commit was reviewed. Review the current listing before copying it.",
  "invalid-source": "The app source at this commit cannot be read as a public listing.",
  "invalid-manifest":
    "The app's package.json needs a valid package name in the publisher's scope and valid metadata.",
  storage: "Executor could not read or write the public app catalog. Try again.",
  network: "Executor could not reach the public app registry. Try again.",
  status: "The public app registry returned an unexpected HTTP status.",
  "invalid-response": "The public app registry returned a response Executor could not read.",
  limit: "The public app registry's response exceeded Executor's size limit.",
  unsupported: "This Executor reads a remote app registry and cannot publish to it.",
} as const;
/** Safe public-catalog failures. */
export const RegistryError = ApiError.define({
  tag: "RegistryError",
  status: 400,
  fields: {
    reason: Schema.Literals([
      "not-found",
      "forbidden",
      "conflict",
      "changed",
      "invalid-source",
      "invalid-manifest",
      "storage",
      "network",
      "status",
      "invalid-response",
      "limit",
      /** This executor reads a remote registry and cannot publish. */
      "unsupported",
    ]),
    /** The remote registry's HTTP status, for a `status` failure. */
    status: Schema.optional(Schema.Int),
  },
  message: ({ reason, status }) =>
    reason === "status" && status !== undefined
      ? `The public app registry responded with HTTP ${status}.`
      : registryFailures[reason],
  recorded: ({ reason, status }) =>
    reason === "status" && status !== undefined
      ? `The public app registry responded with HTTP ${status}.`
      : registryFailures[reason],
});
export type RegistryError = typeof RegistryError.Type;
/** Public reads require a selected commit; a changed listing never silently selects newer code. */
export interface Registry {
  readonly origin: string;
  readonly list: (name?: string) => Effect.Effect<ReadonlyArray<Publication>, RegistryError>;
  readonly snapshot: (
    name: string,
    commit: string,
  ) => Effect.Effect<PublicationSnapshot, RegistryError>;
  /**
   * One file of a listing's selected commit, by path, as its exact bytes. Installation reads the
   * public files a snapshot lists by their blob this way, one at a time.
   */
  readonly file: (
    name: string,
    commit: string,
    path: string,
  ) => Effect.Effect<Uint8Array, RegistryError>;
  /**
   * Read many files of one listing's selected commit. The listing is resolved once, so an install
   * reading its public files does not look it up again for each one.
   */
  readonly files: (
    name: string,
    commit: string,
  ) => Effect.Effect<(path: string) => Effect.Effect<Uint8Array, RegistryError>, RegistryError>;
  /** The icon kept for a listing's selected commit; `not-found` when it has none. */
  readonly icon: (name: string, commit: string) => Effect.Effect<PublicationIcon, RegistryError>;
}

/** A public listing has one stable URL even when its selected commit changes. */
export const registryPublicationPath = (name: string): string =>
  `/explore/${name.slice(1).split("/").map(encodeURIComponent).join("/")}`;

const decodeListingSegment = (segment: string) =>
  Option.liftThrowable(decodeURIComponent)(segment).pipe(
    Option.filter((decoded) => !decoded.includes("/")),
  );

/** Parse a public listing's URL scope and label segments, allowing a single leading `@` and mixed case. */
export const parseRegistryListingSegments = (
  rawScope: string,
  rawLabel: string,
): Option.Option<PackageName> =>
  Option.all([decodeListingSegment(rawScope), decodeListingSegment(rawLabel)]).pipe(
    Option.map(([scope, label]) => {
      const trimmed = scope.startsWith("@") ? scope.slice(1) : scope;
      return `@${trimmed.toLowerCase()}/${label.toLowerCase()}`;
    }),
    Option.filter(Schema.is(PackageName)),
  );

/**
 * Ordered revision-1 package names to query for a parsed listing name: a bare scope checks its
 * `executor.community` scope first and falls back to the bare name; a dotted scope checks itself.
 */
export const registryListingLookupNames = (name: PackageName): ReadonlyArray<PackageName> => {
  const scope = packageScope(name);
  if (scope.includes(".")) return [name];
  const qualified = `@${scope}.${publishingDomain}/${packageLabel(name)}`;
  return Schema.is(PackageName)(qualified) ? [qualified, name] : [name];
};

/**
 * One listing with its owner and retained source. The name is the owner's current scope and the
 * listing's label; storage keeps only the label, so an owner's new scope renames every listing.
 */
export const StoredPublication = Schema.Struct({
  name: PackageName,
  owner: OwnerId,
  app: AppId,
  publication: Publication,
  source: SourceRevision,
  icon: Schema.optional(PublicationIcon),
});
export type StoredPublication = typeof StoredPublication.Type;
/** Host-owned catalog persistence; public callers only see catalog metadata and selected source. */
export interface RegistryStorage {
  readonly get: (name: string) => Effect.Effect<StoredPublication, RegistryError>;
  readonly list: (name?: string) => Effect.Effect<ReadonlyArray<Publication>, RegistryError>;
  readonly owned: (owner: OwnerId) => Effect.Effect<ReadonlyArray<Publication>, RegistryError>;
  readonly publish: (input: StoredPublication) => Effect.Effect<Publication, RegistryError>;
  readonly unpublish: (owner: OwnerId, name: string) => Effect.Effect<void, RegistryError>;
  /**
   * Keep `icon` on the listing's release of `commit`. A listing that was removed or has since
   * published another commit is left as it is: `changed`.
   */
  readonly recordIcon: (input: {
    readonly owner: OwnerId;
    readonly name: PackageName;
    readonly commit: string;
    readonly icon: PublicationIcon;
  }) => Effect.Effect<"recorded" | "changed", RegistryError>;
  /** Optional direct snapshot/file/icon/scope overrides when storage is backed by ATProto. */
  readonly snapshot?: (
    name: string,
    commit: string,
  ) => Effect.Effect<PublicationSnapshot, RegistryError>;
  readonly file?: (
    name: string,
    commit: string,
    path: string,
  ) => Effect.Effect<Uint8Array, RegistryError>;
  readonly icon?: (name: string, commit: string) => Effect.Effect<PublicationIcon, RegistryError>;
  readonly allowsScope?: (owner: OwnerId, scope: string) => Effect.Effect<boolean, RegistryError>;
}
/**
 * Host-only, for data step `14_public_listing_icons`: listings published without the icon their
 * app's code declares. Before #5692 releases kept no icon, and until a listing's icon was also
 * read from builds of the same code, a release of a commit that only renamed or described the app
 * (the Publish dialog's "Rename and continue") was never built and so kept none.
 */
export const PublicListingIconsHost = Symbol.for("executor/PublicListingIconsHost");
/**
 * What the step did with one listing, or would do in a report:
 * - `recorded` / `would_record`: its release now keeps, or would keep, the icon a build of its
 *   published code declared.
 * - `no_icon`: no build among its app's recent ones has its code and declares an inline icon.
 * - `unchanged`: it already keeps an icon.
 * - `changed`: it was removed or published another commit since the step listed it.
 */
export const PublicListingIconOutcome = Schema.Literals([
  "recorded",
  "would_record",
  "no_icon",
  "unchanged",
  "changed",
]);
export type PublicListingIconOutcome = typeof PublicListingIconOutcome.Type;
export interface PublicListingMigrationItem {
  readonly listing: StoredPublication;
  readonly files: SourceFiles;
  readonly icon: PublicationIcon | undefined;
}
export interface PublicListingIcons {
  /** Every listing whose release keeps no icon, by name. Empty when this host keeps no catalog. */
  readonly missing: Effect.Effect<
    ReadonlyArray<{ readonly name: PackageName; readonly owner: OwnerId }>,
    RegistryError
  >;
  /** Every listing currently in the legacy catalog, by name and owner. */
  readonly all: Effect.Effect<
    ReadonlyArray<{ readonly name: PackageName; readonly owner: OwnerId }>,
    RegistryError
  >;
  /** Find the listing's icon again and, if `apply` is set, keep it on its current release. */
  readonly record: (
    name: PackageName,
    apply: boolean,
  ) => Effect.Effect<PublicListingIconOutcome, RegistryError>;
  /** Resolve an app commit's inline built icon for publishing into the ATProto registry. */
  readonly resolveForApp: (input: {
    readonly owner: OwnerId;
    readonly app: AppId;
    readonly commit: typeof SourceCommit.Type;
    readonly files: SourceFiles;
  }) => Effect.Effect<PublicationIcon | undefined, RegistryError>;
  /** Load one legacy listing, its stored source files, and its resolved icon for ATProto migration. */
  readonly snapshotForMigration: (
    name: PackageName,
  ) => Effect.Effect<PublicListingMigrationItem | null, RegistryError>;
  /** Read a binary or stored file from an app revision for packing into an ATProto bundle. */
  readonly readRevisionFile: (input: {
    readonly owner: OwnerId;
    readonly app: AppId;
    readonly commit: typeof SourceCommit.Type;
    readonly path: string;
  }) => Effect.Effect<Uint8Array, RegistryError>;
}
/**
 * Where this executor's public catalog lives. A remote registry only reads another host's
 * listings. A stored catalog is this executor's own, published at the executor's origin.
 */
export type RegistryOptions = Registry | { readonly storage: RegistryStorage };

/** Scope only freshly generated source, before Git retains it. Never rewrite an existing app. */
export const scopeGeneratedPackage = (files: SourceFiles, namespace: string, name: string) =>
  Effect.gen(function* () {
    const file = files.find((file) => file.path === "package.json");
    if (file === undefined || !isTextFile(file))
      return yield* new RegistryError({ reason: "invalid-manifest" });
    const manifest = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(JsonObject))(
      file.content,
    ).pipe(Effect.mapError(() => new RegistryError({ reason: "invalid-manifest" })));
    const qualified = publicPackageName(namespace, name);
    if (Option.isNone(qualified)) return yield* new RegistryError({ reason: "invalid-manifest" });
    return yield* Schema.decodeUnknownEffect(SourceFiles)(
      files.map((entry) =>
        entry === file
          ? { ...entry, content: JSON.stringify({ ...manifest, name: qualified.value }, null, 2) }
          : entry,
      ),
    ).pipe(Effect.mapError(() => new RegistryError({ reason: "invalid-source" })));
  });

export const PublicationInputs = {
  status: Schema.Struct({}),
  /** Check `files` when the caller already holds the working source; otherwise the workspace is read. */
  preview: Schema.Struct({
    app: AppId,
    owner: OwnerId,
    namespace: Schema.NonEmptyString,
    files: Schema.optional(SourceFiles),
  }),
  publish: Schema.Struct({
    app: AppId,
    owner: OwnerId,
    namespace: Schema.NonEmptyString,
    commit: SourceCommit,
  }),
  owned: Schema.Struct({ owner: OwnerId }),
  unpublish: Schema.Struct({ owner: OwnerId, package: PackageName }),
};
export const RegistryInputs = {
  list: Schema.Struct({ name: Schema.optional(PackageName) }),
  snapshot: Schema.Struct({ name: PackageName, commit: SourceCommit }),
  file: Schema.Struct({ name: PackageName, commit: SourceCommit, path: SourceFilePath }),
  icon: Schema.Struct({ name: PackageName, commit: SourceCommit }),
};
