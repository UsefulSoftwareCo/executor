import { Schema } from "effect";

export const ReviewRun = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]*$/u)),
  label: Schema.NonEmptyString,
  journeys: Schema.NonEmptyString,
  asserted: Schema.Boolean,
});
export type ReviewRun = typeof ReviewRun.Type;

export const ReviewExpectation = Schema.Struct({
  exit: Schema.optionalKey(Schema.Union([Schema.Int, Schema.Literal("waiting")])),
  status: Schema.optionalKey(Schema.Int),
  says: Schema.optionalKey(Schema.NonEmptyString),
  lacks: Schema.optionalKey(Schema.NonEmptyString),
});
export type ReviewExpectation = typeof ReviewExpectation.Type;

export const ReviewProofItem = Schema.Struct({
  title: Schema.NonEmptyString,
  claim: Schema.optionalKey(Schema.NonEmptyString),
  finding: Schema.optionalKey(Schema.Literal(true)),
  expect: Schema.optionalKey(Schema.Record(Schema.String, ReviewExpectation)),
  journey: Schema.NonEmptyString,
  command: Schema.optionalKey(Schema.Int),
  runs: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  checkpoints: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  pairs: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  answer: Schema.optionalKey(
    Schema.Struct({ path: Schema.NonEmptyString, fields: Schema.Array(Schema.NonEmptyString) }),
  ),
  note: Schema.optionalKey(Schema.String),
  before: Schema.optionalKey(Schema.Literal("fails")),
  unchanged: Schema.optionalKey(Schema.Literal(true)),
  tabs: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ checkpoint: Schema.NonEmptyString, label: Schema.NonEmptyString }),
    ),
  ),
  requests: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ path: Schema.NonEmptyString, fields: Schema.Array(Schema.NonEmptyString) }),
    ),
  ),
  transcript: Schema.optionalKey(Schema.Literal(true)),
});
export type ReviewProofItem = typeof ReviewProofItem.Type;

export const ReviewDescription = Schema.Struct({
  title: Schema.NonEmptyString,
  problem: Schema.Array(Schema.NonEmptyString),
  fix: Schema.Array(Schema.NonEmptyString),
  proof: Schema.Array(ReviewProofItem),
  quiet: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  watch: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  notCaptured: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
});
export type ReviewDescription = typeof ReviewDescription.Type;

export const ReviewChange = Schema.Struct({
  label: Schema.NonEmptyString,
  base: Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/u)),
  fetchedAt: Schema.NonEmptyString,
  patch: Schema.NonEmptyString,
  surfaceDiff: Schema.NonEmptyString,
  surfaceRan: Schema.Boolean,
  adaptations: Schema.Array(Schema.NonEmptyString),
  gaps: Schema.Array(Schema.NonEmptyString),
  runs: Schema.Array(ReviewRun),
});
export type ReviewChange = typeof ReviewChange.Type;

export const ReviewCommand = Schema.Struct({
  command: Schema.String,
  exitCode: Schema.Number,
  durationMs: Schema.Number,
  stopped: Schema.Boolean,
});
export type ReviewCommand = typeof ReviewCommand.Type;

export const ReviewJourneyResult = Schema.Struct({
  journey: Schema.String,
  status: Schema.Literals(["passed", "failed"]),
  detail: Schema.optionalKey(Schema.String),
  checkpoints: Schema.Array(Schema.String),
});
export type ReviewJourneyResult = typeof ReviewJourneyResult.Type;

export const ReviewExchange = Schema.Struct({
  from: Schema.String,
  method: Schema.String,
  path: Schema.String,
  status: Schema.Number,
  request: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  response: Schema.optionalKey(Schema.Unknown),
});
export type ReviewExchange = typeof ReviewExchange.Type;

export const reviewVerdicts = ["passed", "inconclusive", "failed"] as const;
export type ReviewVerdict = (typeof reviewVerdicts)[number];

export const reviewFiles = {
  description: "description.json",
  change: "change.json",
  page: "index.html",
  evidence: "evidence",
  verdict: "verdict.json",
  keptFromJourney: [
    "transcript.txt",
    "commands.json",
    "result.json",
    "http.json",
    "failure.png",
    "failure.aria.yml",
  ],
} as const;

export class ReviewInputInvalid extends Schema.TaggedError<ReviewInputInvalid>()(
  "ReviewInputInvalid",
  { file: Schema.String, detail: Schema.String },
) {
  override get message() {
    return `${this.file} is not a valid review input: ${this.detail}`;
  }
}
