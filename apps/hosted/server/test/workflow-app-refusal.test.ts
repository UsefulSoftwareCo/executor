import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { withRunsOfAMember } from "../testing/workflow-app-refusal.ts";
import declarations from "./workflow-app-refusal.verifies.ts";

const ended = { ok: false, status: "errored", failure: "credentials" };

tests(declarations, {
  "a-run-ends-at-once-without-the-app": property(
    {},
    () =>
      withRunsOfAMember((run) =>
        Effect.gen(function* () {
          for (const account of [true, false]) {
            expect(yield* run({ leaves: "before it opens", account })).toEqual({
              ...ended,
              done: [],
              reads: 1,
            });
            expect(yield* run({ leaves: "between its steps", account })).toEqual({
              ...ended,
              done: ["fetch"],
              reads: 3,
            });
          }
        }),
      ),
    { runs: 1 },
  ),
});
