import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Cause, Effect, Schema } from "effect";
import { failureMessage, type PageError } from "../src/contracts/errors.ts";
import declarations from "./page-errors.verifies.ts";

const messageFor = (error: PageError) => {
  try {
    return failureMessage(Cause.fail(error));
  } catch (thrown) {
    return `The page is gone: ${String(thrown)}`;
  }
};

tests(declarations, {
  "an-unknown-error-has-a-message": property(
    { _tag: Schema.String.check(Schema.isPattern(/^MadeUp[A-Z][a-z]{1,12}$/u)) },
    ({ _tag }) =>
      Effect.sync(() => {
        const general = {
          title: "Something went wrong",
          description: "The request did not finish. Try again.",
        };
        for (const tag of [_tag, "ToolBlocked"]) {
          const unknown = Object.assign(new Error("made up"), { _tag: tag });
          expect(messageFor(unknown)).toEqual(general);
          expect(messageFor({ _tag: tag, message: "made up" })).toEqual(general);
        }
        const misshapen = { _tag: "AccountCheckRefused", appMessage: { detail: "made up" } };
        expect(messageFor(Object.assign(new Error("made up"), misshapen))).toEqual(general);
      }),
  ),
});
