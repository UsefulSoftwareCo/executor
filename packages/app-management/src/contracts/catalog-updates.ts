import type { Effect, Option } from "effect";
import { Schema } from "effect";
import { AppId } from "@executor-js/sdk/core";

export const catalogUpdatesName = "catalog-updates";

export const catalogUpdateWaitMs = 24 * 60 * 60 * 1000;

const Hex = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u));
const Millis = Schema.Int.check(Schema.isGreaterThan(0));
const CatalogId = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]*$/u));

export const SignedCatalogList = Schema.Struct({
  signed: Schema.String,
  signature: Schema.String,
});
export type SignedCatalogList = typeof SignedCatalogList.Type;

export const CatalogUpdateList = Schema.Struct({
  purpose: Schema.Literal("executor-catalog-updates"),
  version: Schema.Literal(1),
  signedAt: Millis,
  expiresAt: Millis,
  apps: Schema.Record(CatalogId, Hex),
});
export type CatalogUpdateList = typeof CatalogUpdateList.Type;

export const CatalogAppUpdates = Schema.Struct({
  version: Schema.Literal(1),
  package: Schema.NonEmptyString,
  digest: Hex,
  releasedAt: Millis,
  follows: Schema.Array(Hex),
  holds: Schema.Array(Hex),
});
export type CatalogAppUpdates = typeof CatalogAppUpdates.Type;

export const CatalogAppSource = Schema.Struct({
  package: Schema.NonEmptyString,
  files: Schema.NonEmptyArray(
    Schema.Struct({ path: Schema.NonEmptyString, content: Schema.String }),
  ),
});

export class CatalogListRefused extends Schema.TaggedError<CatalogListRefused>()(
  "CatalogListRefused",
  {
    reason: Schema.Literals([
      "unavailable",
      "unsigned",
      "wrong-signature",
      "unreadable",
      "expired",
      "not-yet-valid",
      "older",
      "record-differs",
      "source-differs",
    ]),
  },
) {}

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const CatalogUpdatesControl = Schema.Struct({
  step: Schema.NonEmptyString,
  mode: Schema.Literals(["stop", "report", "apply", "put-back"]),
  organizations: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  apps: Schema.optionalKey(Schema.Array(AppId)),
  percent: Schema.optionalKey(Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 100 }))),
  most: Count,
  failures: Schema.Int.check(Schema.isGreaterThan(0)),
  pace: Count,
}).check(
  Schema.makeFilter(({ organizations, apps, percent }) =>
    percent === undefined || (organizations === undefined && apps === undefined)
      ? undefined
      : "A step names its organizations and apps, or a share of all apps, not both.",
  ),
);
export type CatalogUpdatesControl = typeof CatalogUpdatesControl.Type;

export interface CatalogUpdatesFeed {
  readonly list: Effect.Effect<string, unknown>;
  readonly updates: (id: string) => Effect.Effect<string, unknown>;
  readonly source: (id: string) => Effect.Effect<string, unknown>;
}

export interface CatalogUpdatesSettings {
  readonly feedUrl: URL;
  readonly feed: CatalogUpdatesFeed;
  readonly keys: ReadonlyArray<string>;
  readonly control: Effect.Effect<Option.Option<string>, unknown>;
  readonly deadline: number;
}

export const CatalogUpdatesTick = Schema.Struct({
  status: Schema.Literals(["off", "stopped", "halted", "refused", "ran"]),
  reason: Schema.optionalKey(Schema.String),
  looked: Count,
  handled: Count,
  failed: Count,
});
export type CatalogUpdatesTick = typeof CatalogUpdatesTick.Type;

export class CatalogUpdatesUnavailable extends Schema.TaggedError<CatalogUpdatesUnavailable>()(
  "CatalogUpdatesUnavailable",
  {},
) {}
