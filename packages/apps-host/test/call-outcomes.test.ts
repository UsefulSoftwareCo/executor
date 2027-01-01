import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { StorageError, ToolCallFailed } from "@executor-js/sdk/core";
import { Arbitrary, Effect, Schema } from "effect";
import { callEndingWith, commandHint, endingNames } from "../testing/call-outcomes.ts";
import declarations from "./call-outcomes.verifies.ts";

const warning = "This call may have changed data.";
const longestMessage = 4_096;

tests(declarations, {
  "failure-says-what-may-have-changed": property(
    {
      ending: Arbitrary.schema(Schema.Literals(endingNames)),
      readOnly: Schema.Boolean,
    },
    ({ ending, readOnly }) =>
      Effect.gen(function* () {
        const { failure, ran, wrote } = yield* callEndingWith(ending, readOnly);
        const warns = ran && wrote;
        if (Schema.is(StorageError)(failure)) {
          expect(failure.mayHaveWritten, ending).toBe(warns ? true : undefined);
          expect(failure.recovery.instructions.startsWith(warning.slice(0, -1)), ending).toBe(
            warns,
          );
          return;
        }
        expect(Schema.is(ToolCallFailed)(failure), String(failure)).toBe(true);
        if (!Schema.is(ToolCallFailed)(failure)) return;
        expect(failure.mayHaveWritten, `${ending}: ${failure.reason}`).toBe(
          warns ? true : undefined,
        );
        expect(failure.description.endsWith(warning), failure.description).toBe(warns);
        if (ending.startsWith("the tool answers with"))
          expect(failure.description, ending).toContain(commandHint);
        if (warns) expect(failure.description.length).toBeLessThanOrEqual(longestMessage);
        expect(failure.stopped?.tag === "NotStarted", failure.description).toBe(!ran);
        if (ran)
          expect(
            failure.description.replaceAll("the rest of the call did not run", ""),
            ending,
          ).not.toMatch(/did not run/iu);
        else expect(failure.description).toContain("The call did not run.");
      }),
    {
      seed: 20261229,
      runs: 100,
      regressions: Object.fromEntries(
        endingNames.flatMap((ending) => [
          [`read: ${ending}`, { ending, readOnly: true }],
          [`write: ${ending}`, { ending, readOnly: false }],
        ]),
      ),
    },
  ),
});
