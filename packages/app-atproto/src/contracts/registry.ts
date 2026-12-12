import { Schema } from "effect";
import { ApiError } from "@executor-js/utils/api-error";
import {
  isListingSkillName,
  ListingSkillLimit,
  listingSkillLimitMessage,
  listingSkillLimits,
  PackageName,
  SourceCommit,
  SourceFilePath,
} from "@executor-js/sdk/core";
import {
  AdvisorySeverity,
  AspectRatio,
  AtUri,
  CidString,
  Did,
  Handle,
  Integrity,
  LabelValue,
  maxVersionRequestLength,
  SemVer,
  VersionManifest,
} from "./lexicons.ts";

export const PackageVisibility = Schema.Literals(["public", "private"]);
export type PackageVisibility = typeof PackageVisibility.Type;

/** One label in force on a version, with the DID that signed it. */
export const ActiveLabel = Schema.Struct({
  val: LabelValue,
  issuer: Did,
  reason: Schema.optional(Schema.String),
  severity: Schema.optional(AdvisorySeverity),
  url: Schema.optional(Schema.String),
  createdAt: Schema.String,
});
export type ActiveLabel = typeof ActiveLabel.Type;

export const BundleView = Schema.Struct({
  cid: CidString,
  size: Schema.Int,
  mimeType: Schema.String,
  url: Schema.String,
});
export type BundleView = typeof BundleView.Type;

export const ScreenshotView = Schema.Struct({
  cid: CidString,
  size: Schema.Int,
  mimeType: Schema.String,
  url: Schema.String,
  alt: Schema.optional(Schema.String),
  aspectRatio: Schema.optional(AspectRatio),
});
export type ScreenshotView = typeof ScreenshotView.Type;

export const SkillView = Schema.Struct({
  name: Schema.String.check(Schema.makeFilter(isListingSkillName)),
  description: Schema.String.check(Schema.isMaxLength(listingSkillLimits.descriptionChars)),
  files: Schema.Array(SourceFilePath).check(Schema.isMinLength(1)),
  url: Schema.String,
});
export type SkillView = typeof SkillView.Type;

/**
 * A version the registry resolved and verified: the publisher's DID document key signed the
 * version and package records, the bundle's bytes hash to its CID and integrity, and the handle
 * the name was resolved through currently points at `did` (or not, in `identity`).
 */
export const ResolvedVersion = Schema.Struct({
  name: PackageName,
  handle: Handle,
  did: Did,
  version: SemVer,
  uri: AtUri,
  cid: CidString,
  integrity: Integrity,
  bundle: BundleView,
  icon: Schema.optional(BundleView),
  readme: Schema.optional(BundleView),
  screenshots: Schema.optional(Schema.Array(ScreenshotView)),
  skills: Schema.optional(Schema.Array(SkillView)),
  preview: Schema.optional(BundleView),
  previewUrl: Schema.optional(Schema.String),
  manifest: VersionManifest,
  visibility: PackageVisibility,
  publishedAt: Schema.String,
  source: Schema.optional(Schema.Struct({ commit: SourceCommit })),
  package: Schema.Struct({ uri: AtUri, cid: CidString }),
  labels: Schema.Array(ActiveLabel),
  attestation: Schema.NullOr(Schema.Struct({ uri: AtUri, cid: CidString, issuer: Did })),
  identity: Schema.Struct({
    handleDid: Schema.NullOr(Did),
    matches: Schema.Boolean,
  }),
  verified: Schema.Struct({
    signature: Schema.Literal(true),
    integrity: Schema.Literal(true),
  }),
});
export type ResolvedVersion = typeof ResolvedVersion.Type;

export const VersionSummary = Schema.Struct({
  version: SemVer,
  uri: AtUri,
  cid: CidString,
  integrity: Integrity,
  publishedAt: Schema.String,
  labels: Schema.Array(LabelValue),
});
export type VersionSummary = typeof VersionSummary.Type;

export const PackageView = Schema.Struct({
  name: PackageName,
  handle: Handle,
  did: Did,
  uri: AtUri,
  description: Schema.optional(Schema.String),
  visibility: PackageVisibility,
  versions: Schema.Array(VersionSummary),
});
export type PackageView = typeof PackageView.Type;

/** A listing drawn from Executor's app catalog: `entry` is the id `apps.install` takes, `source` its published source. */
export const ExploreCatalogTemplate = Schema.Struct({
  entry: Schema.NonEmptyString,
  source: Schema.String,
});
export type ExploreCatalogTemplate = typeof ExploreCatalogTemplate.Type;

export const ExploreListing = Schema.Struct({
  name: PackageName,
  handle: Handle,
  did: Did,
  version: SemVer,
  cid: CidString,
  integrity: Integrity,
  title: Schema.optional(Schema.String),
  description: Schema.String,
  publishedAt: Schema.String,
  commit: Schema.optional(SourceCommit),
  icon: Schema.optional(BundleView),
  readme: Schema.optional(BundleView),
  screenshots: Schema.optional(Schema.Array(ScreenshotView)),
  skills: Schema.optional(Schema.Array(SkillView)),
  previewUrl: Schema.optional(Schema.String),
  catalog: Schema.optional(ExploreCatalogTemplate),
});
export type ExploreListing = typeof ExploreListing.Type;

export const ExploreQuery = Schema.Struct({
  name: Schema.optional(Schema.String.check(Schema.isMaxLength(256))),
  handle: Schema.optional(Schema.String.check(Schema.isMaxLength(256))),
});
export type ExploreQuery = typeof ExploreQuery.Type;

/**
 * Pins a lockfile records. A `did` alone refuses a name whose handle now points at another DID;
 * `did` with `integrity` fetches that exact release from that DID even when it is yanked or the
 * handle moved.
 */
export const ResolveQuery = Schema.Struct({
  name: PackageName,
  version: Schema.optional(Schema.String.check(Schema.isMaxLength(maxVersionRequestLength))),
  did: Schema.optional(Did),
  integrity: Schema.optional(Integrity),
});
export type ResolveQuery = typeof ResolveQuery.Type;

export const PublishVersionPayload = Schema.Struct({
  commit: SourceCommit,
  visibility: Schema.optional(PackageVisibility),
});

export const LabelPayload = Schema.Struct({
  package: PackageName,
  version: SemVer,
  label: LabelValue,
  negate: Schema.optional(Schema.Boolean),
  reason: Schema.optional(Schema.String.check(Schema.isMaxLength(1000))),
  severity: Schema.optional(AdvisorySeverity),
  url: Schema.optional(Schema.String.check(Schema.isMaxLength(2000))),
});
export type LabelPayload = typeof LabelPayload.Type;

export const BundleQuery = Schema.Struct({ did: Did, cid: CidString });

/** Where a version's preview is served: `<prefix><did>/<preview cid>/<file>`, sandboxed. */
export const previewPathPrefix = "/api/registry/preview/";

/** The address of a preview's page under `origin`. */
export const previewPageUrl = (origin: string, did: string, cid: string) =>
  `${origin.replace(/\/$/u, "")}${previewPathPrefix}${encodeURIComponent(did)}/${cid}/index.html`;

/** Where a version's static skill files are served: `<prefix><did>/<version rkey>/<skill>/<file>`. */
export const skillPathPrefix = "/api/registry/skill/";

/** The base address for one skill's files under `origin` (ends with `/`). */
export const skillBaseUrl = (origin: string, did: string, versionRkey: string, skill: string) =>
  `${origin.replace(/\/$/u, "")}${skillPathPrefix}${encodeURIComponent(did)}/${encodeURIComponent(versionRkey)}/${encodeURIComponent(skill)}/`;

/** The path a domain serves its ATProto DID at, as text/plain: https://atproto.com/specs/handle */
export const handleVerificationPath = "/.well-known/atproto-did";

/**
 * An organization's permanent publisher DID and the handles it publishes under: its Executor
 * handle, and the custom domain it proved it controls by serving the DID at `verificationPath`.
 */
export const PublisherIdentityView = Schema.Struct({
  did: Did,
  defaultHandle: Handle,
  customHandle: Schema.NullOr(Handle),
  handles: Schema.Array(Handle),
  didDocumentUrl: Schema.String,
  verificationPath: Schema.Literal(handleVerificationPath),
});
export type PublisherIdentityView = typeof PublisherIdentityView.Type;

export const ClaimDomainPayload = Schema.Struct({
  domain: Schema.String.check(Schema.isMaxLength(253)),
});

const packageFailures = {
  "not-found": "No package, version or record matches this request.",
  forbidden: "This caller may not publish or label under this package name.",
  "version-exists":
    "This version is already published with different contents. Versions are immutable: publish a new version.",
  "visibility-changed":
    "This package was first published with another visibility. Its visibility cannot change by publishing.",
  "invalid-manifest":
    "package.json needs a name in the publisher's scope and a semantic version, such as 1.0.0.",
  "invalid-source": "The source at this commit cannot be packed as a bundle.",
  "skill-listing-limit": "Reduce the size of the skills shown on Explore.",
  "version-record-too-large":
    "The signed version metadata is too large. Reduce the metadata in package.json and publish again.",
  yanked:
    "This version is yanked. It is never selected for new installs; pin its DID and integrity to fetch it.",
  "identity-changed":
    "This package's handle now belongs to a different DID than the one pinned. Check the new publisher before trusting it.",
  "integrity-mismatch": "The bundle's bytes do not match its recorded integrity hash.",
  "signature-invalid": "A record's signature does not verify with its publisher's DID document.",
  "handle-mismatch":
    "The handle and the DID do not name each other: the domain must serve the publisher's DID as text/plain at /.well-known/atproto-did.",
  "invalid-handle":
    "Use a public domain name you control, such as apps.example.com. Executor's own handles cannot be claimed as a custom domain.",
  network: "Executor could not reach the domain, the publisher's DID document or its repository.",
  "invalid-response": "The publisher's DID document or repository returned an unreadable answer.",
  storage: "Executor could not read or write the package registry. Try again.",
  unsupported: "This Executor does not host a package registry.",
} as const;

/** Package registry failures, including verification failures of federated publishers. */
export const PackageRegistryError = ApiError.define({
  tag: "PackageRegistryError",
  status: 400,
  fields: {
    reason: Schema.Literals(Object.keys(packageFailures) as Array<keyof typeof packageFailures>),
    expectedDid: Schema.optional(Schema.String),
    actualDid: Schema.optional(Schema.String),
    skillLimit: Schema.optional(ListingSkillLimit),
  },
  message: ({ reason, skillLimit }) =>
    reason === "skill-listing-limit" && skillLimit !== undefined
      ? listingSkillLimitMessage(skillLimit)
      : packageFailures[reason],
});
export type PackageRegistryError = typeof PackageRegistryError.Type;
export type PackageFailure = keyof typeof packageFailures;

/** https://www.w3.org/TR/did-core/ with the fields ATProto reads. */
export const DidDocument = Schema.Struct({
  id: Did,
  alsoKnownAs: Schema.optional(Schema.Array(Schema.String)),
  verificationMethod: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        type: Schema.String,
        controller: Schema.optional(Schema.String),
        publicKeyMultibase: Schema.optional(Schema.String),
      }),
    ),
  ),
  service: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        type: Schema.String,
        serviceEndpoint: Schema.Unknown,
      }),
    ),
  ),
});
export type DidDocument = typeof DidDocument.Type;
