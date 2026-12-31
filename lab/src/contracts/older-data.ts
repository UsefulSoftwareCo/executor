import { Schema } from "effect";

export const OlderDataFacts = Schema.Struct({
  release: Schema.String,
  url: Schema.String,
  apiKey: Schema.String,
  email: Schema.String,
  password: Schema.String,
});
export type OlderDataFacts = typeof OlderDataFacts.Type;
