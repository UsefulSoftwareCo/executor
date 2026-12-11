import { Schema } from "effect";
import {
  isListingSkillName,
  listingSkillLimits,
  PackageName,
  SourceCommit,
  SourceFilePath,
} from "@executor-js/sdk/core";

/** https://atproto.com/specs/did : the methods this registry resolves. */
export const Did = Schema.String.check(
  Schema.isPattern(/^did:(?:web|plc|key):[A-Za-z0-9._:%-]{1,2000}$/u),
).pipe(Schema.brand("Did"));
export type Did = typeof Did.Type;

/** https://atproto.com/specs/handle */
export const Handle = Schema.String.check(
  Schema.isPattern(
    /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/u,
  ),
);
export type Handle = typeof Handle.Type;

/** A CIDv1 string, base32, sha2-256: https://atproto.com/specs/data-model#link-and-cid-formats */
export const CidString = Schema.String.check(Schema.isPattern(/^b[a-z2-7]{58,}$/u));
export type CidString = typeof CidString.Type;

/** https://atproto.com/specs/record-key */
export const RecordKey = Schema.String.check(
  Schema.isPattern(/^(?!\.{1,2}$)[A-Za-z0-9._:~-]{1,512}$/u),
);
export type RecordKey = typeof RecordKey.Type;

export const AtUri = Schema.String.check(
  Schema.isPattern(/^at:\/\/did:[a-z]+:[A-Za-z0-9._:%-]+\/[a-zA-Z0-9.-]+\/[A-Za-z0-9._:~-]+$/u),
);
export type AtUri = typeof AtUri.Type;

const maxVersionNumberDigits = 9;
const maxPrereleaseIdentifierLength = 40;
const maxPrereleaseIdentifiers = 9;
const versionNumber = `(?:0|[1-9]\\d{0,${maxVersionNumberDigits - 1}})`;
const prereleaseIdentifier = `[0-9A-Za-z-]{1,${maxPrereleaseIdentifierLength}}`;

/** Semantic version without build metadata, which record keys cannot hold. */
export const SemVer = Schema.String.check(
  Schema.isPattern(
    new RegExp(
      `^${versionNumber}\\.${versionNumber}\\.${versionNumber}(?:-${prereleaseIdentifier}(?:\\.${prereleaseIdentifier}){0,${maxPrereleaseIdentifiers - 1}})?$`,
      "u",
    ),
  ),
);
export type SemVer = typeof SemVer.Type;

/** The longest version `SemVer` accepts, in characters. */
export const maxSemVerLength =
  3 * maxVersionNumberDigits +
  2 +
  1 +
  maxPrereleaseIdentifiers * maxPrereleaseIdentifierLength +
  (maxPrereleaseIdentifiers - 1);

/** The longest version request a resolve takes, in characters: any `SemVer` behind a `>=`. */
export const maxVersionRequestLength = maxSemVerLength + ">=".length;

/** Subresource-integrity form of the bundle's sha2-256 digest, as npm lockfiles keep it. */
export const Integrity = Schema.String.check(Schema.isPattern(/^sha256-[A-Za-z0-9+/]{43}=$/u));
export type Integrity = typeof Integrity.Type;

export const CidLink = Schema.Struct({ $link: CidString });
export const BytesValue = Schema.Struct({
  $bytes: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9+/]*$/u)),
});
export const BlobRef = Schema.Struct({
  $type: Schema.Literal("blob"),
  ref: CidLink,
  mimeType: Schema.String,
  size: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type BlobRef = typeof BlobRef.Type;
/** com.atproto.repo.strongRef */
export const StrongRef = Schema.Struct({ uri: AtUri, cid: CidString });
export type StrongRef = typeof StrongRef.Type;

export const collections = {
  package: "sh.executor.package.record",
  version: "sh.executor.package.version",
  attestation: "sh.executor.package.attestation",
  label: "sh.executor.package.label",
} as const;
export type Collection = (typeof collections)[keyof typeof collections];
export const Collection = Schema.Literals(Object.values(collections));

export const bundleMimeType = "application/vnd.executor.bundle+cbor";
export const previewMimeType = "application/vnd.executor.preview+cbor";
export const readmeMimeType = "text/markdown";
export const iconMimeTypes = [
  "image/png",
  "image/svg+xml",
  "image/webp",
  "image/jpeg",
  "image/gif",
  "image/x-icon",
] as const;
export type IconMimeType = (typeof iconMimeTypes)[number];
export const maxIconBytes = 1024 * 1024;
export const maxReadmeBytes = 512 * 1024;
export const screenshotMimeTypes = ["image/png", "image/webp", "image/jpeg"] as const;
export type ScreenshotMimeType = (typeof screenshotMimeTypes)[number];
export const maxScreenshots = 5;
export const maxScreenshotBytes = 2 * 1024 * 1024;
export const maxPreviewBytes = 8 * 1024 * 1024;

export const AspectRatio = Schema.Struct({
  width: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  height: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
});
export type AspectRatio = typeof AspectRatio.Type;

export const VersionScreenshot = Schema.Struct({
  image: BlobRef,
  alt: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
  aspectRatio: Schema.optional(AspectRatio),
});
export type VersionScreenshot = typeof VersionScreenshot.Type;

const skillBytesEncoder = new TextEncoder();

export const VersionSkill = Schema.Struct({
  name: Schema.String.check(Schema.makeFilter(isListingSkillName)),
  description: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(listingSkillLimits.descriptionChars),
  ),
  files: Schema.Array(
    SourceFilePath.check(Schema.isMaxLength(listingSkillLimits.filePathChars)),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(listingSkillLimits.files)),
});
export type VersionSkill = typeof VersionSkill.Type;

/** The label after the scope, such as `notes` in `@acme.executor.community/notes`. */
export const PackageLabel = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,62}$/u));

/** `sh.executor.package.record`: a package's permanent declaration in its publisher's repository. */
export const PackageRecord = Schema.Struct({
  $type: Schema.Literal(collections.package),
  name: PackageLabel,
  publisher: Did,
  handle: Handle,
  description: Schema.optional(Schema.String.check(Schema.isMaxLength(2000))),
  license: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
  sourceRepo: Schema.optional(Schema.String.check(Schema.isMaxLength(2000))),
  createdAt: Schema.String,
  sig: BytesValue,
});
export type PackageRecord = typeof PackageRecord.Type;

/** The package.json fields a version record keeps: enough to resolve and display it. */
export const VersionManifest = Schema.Struct({
  name: PackageName,
  version: SemVer,
  description: Schema.optional(Schema.String.check(Schema.isMaxLength(2000))),
  license: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
  dependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  executor: Schema.optional(
    Schema.Struct({ title: Schema.optional(Schema.String.check(Schema.isMaxLength(120))) }),
  ),
});
export type VersionManifest = typeof VersionManifest.Type;

/** `sh.executor.package.version`: one immutable release and its content-addressed bundle. */
export const VersionRecord = Schema.Struct({
  $type: Schema.Literal(collections.version),
  package: StrongRef,
  publisher: Did,
  version: SemVer,
  manifest: VersionManifest,
  bundle: BlobRef,
  icon: Schema.optional(BlobRef),
  readme: Schema.optional(BlobRef),
  screenshots: Schema.optional(
    Schema.Array(VersionScreenshot).check(Schema.isMaxLength(maxScreenshots)),
  ),
  skills: Schema.optional(
    Schema.Array(VersionSkill).check(
      Schema.isMaxLength(listingSkillLimits.count),
      Schema.makeFilter(
        (skills) =>
          skillBytesEncoder.encode(JSON.stringify(skills)).length <=
          listingSkillLimits.metadataBytes,
      ),
    ),
  ),
  preview: Schema.optional(BlobRef),
  integrity: Integrity,
  source: Schema.optional(Schema.Struct({ commit: SourceCommit })),
  createdAt: Schema.String,
  sig: BytesValue,
});
export type VersionRecord = typeof VersionRecord.Type;

/** `sh.executor.package.attestation`: the registry's countersignature over a hosted publish. */
export const AttestationRecord = Schema.Struct({
  $type: Schema.Literal(collections.attestation),
  subject: StrongRef,
  publisher: Did,
  handle: Handle,
  integrity: Integrity,
  provenance: Schema.Struct({
    kind: Schema.Literal("executor-hosted"),
    sourceCommit: Schema.optional(SourceCommit),
  }),
  createdAt: Schema.String,
  sig: BytesValue,
});
export type AttestationRecord = typeof AttestationRecord.Type;

export const LabelValue = Schema.Literals(["yanked", "deprecated", "advisory"]);
export type LabelValue = typeof LabelValue.Type;
export const AdvisorySeverity = Schema.Literals(["low", "moderate", "high", "critical"]);

/** `sh.executor.package.label`: a signed signal about one version. Labels are added, never deleted. */
export const LabelRecord = Schema.Struct({
  $type: Schema.Literal(collections.label),
  subject: StrongRef,
  val: LabelValue,
  neg: Schema.optional(Schema.Boolean),
  reason: Schema.optional(Schema.String.check(Schema.isMaxLength(1000))),
  severity: Schema.optional(AdvisorySeverity),
  url: Schema.optional(Schema.String.check(Schema.isMaxLength(2000))),
  createdAt: Schema.String,
  sig: BytesValue,
});
export type LabelRecord = typeof LabelRecord.Type;

export const recordSchemas = {
  [collections.package]: PackageRecord,
  [collections.version]: VersionRecord,
  [collections.attestation]: AttestationRecord,
  [collections.label]: LabelRecord,
} as const;
