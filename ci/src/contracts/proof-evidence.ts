import { Schema } from "effect";
import {
  Check,
  EvidenceId,
  EvidenceType,
  Feature,
  PairExpectation,
  ReportedStatus,
  Size,
  Surface,
  Timing,
} from "./proof-manifest.ts";

export const PlannedItem = Schema.Struct({
  id: EvidenceId,
  feature: Schema.NonEmptyString,
  type: EvidenceType,
  surface: Surface,
  caption: Schema.NonEmptyString,
  viewport: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[0-9]{2,5}x[0-9]{2,5}$/u))),
  pair: Schema.optionalKey(Schema.Struct({ expected: PairExpectation })),
});
export type PlannedItem = typeof PlannedItem.Type;

export const EvidencePlan = Schema.Struct({
  features: Schema.Array(Feature),
  items: Schema.Array(PlannedItem),
});
export type EvidencePlan = typeof EvidencePlan.Type;

export const ItemResult = Schema.Struct({
  status: ReportedStatus,
  detail: Schema.optionalKey(Schema.String),
  durationMs: Schema.optionalKey(Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))),
  omitted: Schema.optionalKey(Schema.Struct({ reason: Schema.String, keptIn: Schema.String })),
});
export type ItemResult = typeof ItemResult.Type;

export const evidenceLayout = {
  plan: "plan.json",
  items: "items",
  result: "result.json",
  checks: "checks.json",
  timings: "timings.json",
  sizes: "sizes.json",
} as const;

export const EvidencePlanJson = Schema.fromJsonString(EvidencePlan);
export const ItemResultJson = Schema.fromJsonString(ItemResult);
export const ChecksJson = Schema.fromJsonString(Schema.Array(Check));
export const TimingsJson = Schema.fromJsonString(Schema.Array(Timing));
export const SizesJson = Schema.fromJsonString(Schema.Array(Size));
