import { Schema } from "effect";
import type { SourceFiles } from "@executor-js/sdk/core";

export const CatalogFollowMode = Schema.Literals(["report", "apply"]);
export type CatalogFollowMode = typeof CatalogFollowMode.Type;

export const builtInCatalogPackage = "@executor.sh/executor";

export interface CatalogRelease {
  readonly package: string;
  readonly files: SourceFiles;
  readonly digest: string;
  readonly follows: ReadonlySet<string>;
}

export const CatalogFollowOutcome = Schema.Literals([
  "followed",
  "would-follow",
  "current",
  "not-catalog",
  "undeployed",
  "turned-off",
  "version-chosen",
  "not-followed",
  "source-differs",
  "background-work",
  "requirements-changed",
  "stores-data",
  "build-failed",
  "conflict",
  "unfinished",
  "removed",
  "failed",
]);
export type CatalogFollowOutcome = typeof CatalogFollowOutcome.Type;

export class CatalogReleaseInvalid extends Schema.TaggedError<CatalogReleaseInvalid>()(
  "CatalogReleaseInvalid",
  { package: Schema.String },
) {}

export class CatalogRequirementsChanged extends Schema.TaggedError<CatalogRequirementsChanged>()(
  "CatalogRequirementsChanged",
  {},
) {}

export class CatalogSourceDiffers extends Schema.TaggedError<CatalogSourceDiffers>()(
  "CatalogSourceDiffers",
  {},
) {}

export class CatalogReleaseStoresData extends Schema.TaggedError<CatalogReleaseStoresData>()(
  "CatalogReleaseStoresData",
  {},
) {}

export class CatalogSourceNotPutBack extends Schema.TaggedError<CatalogSourceNotPutBack>()(
  "CatalogSourceNotPutBack",
  { cause: Schema.Defect() },
) {}

export class CatalogUpdatesTurnedOff extends Schema.TaggedError<CatalogUpdatesTurnedOff>()(
  "CatalogUpdatesTurnedOff",
  {},
) {}

export const CatalogUpdateRecord = Schema.Struct({
  version: Schema.Literal(1),
  package: Schema.NonEmptyString,
  digest: Schema.NonEmptyString,
  follows: Schema.Array(Schema.NonEmptyString),
  holds: Schema.Array(Schema.NonEmptyString),
});
export type CatalogUpdateRecord = typeof CatalogUpdateRecord.Type;

export const AutomaticUpdatesState = Schema.Literals([
  "on",
  "off",
  "edited",
  "older-version",
  "background-work",
  "unknown-version",
]);
export type AutomaticUpdatesState = typeof AutomaticUpdatesState.Type;
