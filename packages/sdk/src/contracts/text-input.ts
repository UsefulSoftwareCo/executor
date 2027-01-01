import { Schema } from "effect";

/** What a refusal of text that holds NUL says it expected. */
export const textWithoutNul = "text without NUL characters";

/**
 * PostgreSQL text columns cannot store NUL, even in a lookup parameter. Text a request stores or
 * looks up carries this check; content that is only passed on, such as a tool's input, does not.
 */
export const withoutNul = Schema.makeFilter((text: string) =>
  text.includes("\0") ? `Expected ${textWithoutNul}` : undefined,
);

export const NonEmptyTextInput = Schema.NonEmptyString.check(
  // eslint-disable-next-line no-control-regex
  Schema.isPattern(/^[^\u0000]*$/u, { expected: textWithoutNul }),
);
