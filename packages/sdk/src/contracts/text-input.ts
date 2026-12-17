import { Schema } from "effect";

/** PostgreSQL text columns cannot store NUL, even in a lookup parameter. */
export const NonEmptyTextInput = Schema.NonEmptyString.check(
  // eslint-disable-next-line no-control-regex
  Schema.isPattern(/^[^\u0000]*$/u, { expected: "text without NUL characters" }),
);
