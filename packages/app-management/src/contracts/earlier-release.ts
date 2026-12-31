import { Schema } from "effect";

export const earlierRelease = "2.0.0-beta.85";

export class EarlierReleaseNeeded extends Schema.TaggedError<EarlierReleaseNeeded>()(
  "EarlierReleaseNeeded",
  { message: Schema.String },
) {}

export class EarlierReleaseUnknown extends Schema.TaggedError<EarlierReleaseUnknown>()(
  "EarlierReleaseUnknown",
  { cause: Schema.Defect() },
) {}
