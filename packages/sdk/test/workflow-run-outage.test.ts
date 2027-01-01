import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { runThroughOutage } from "../testing/workflow-outage.ts";
import declarations from "./workflow-run-outage.verifies.ts";

const Outage = {
  failure: Schema.Literals(["sign-in service down", "storage down", "sign-in ended"]),
  at: Schema.Literals(["opening the run", "a step"]),
  lasts: Schema.Literals(["a moment", "for good"]),
};
const every = Object.fromEntries(
  Outage.failure.literals.flatMap((failure) =>
    Outage.at.literals.flatMap((at) =>
      Outage.lasts.literals.map((lasts) => [
        `${failure} at ${at}, ${lasts}`,
        { failure, at, lasts },
      ]),
    ),
  ),
);

tests(declarations, {
  "outlives-a-short-outage": property(
    Outage,
    ({ failure, at, lasts }) =>
      Effect.gen(function* () {
        const goesOn = failure !== "sign-in ended" && lasts === "a moment";
        const again = failure === "sign-in ended" ? 0 : lasts === "a moment" ? 1 : undefined;
        expect(yield* runThroughOutage({ failure, at, lasts })).toEqual({
          ok: goesOn,
          status: goesOn ? "complete" : "errored",
          failure: goesOn ? null : "credentials",
          ...(at === "opening the run"
            ? { reads: again === undefined ? 6 : goesOn ? 3 : 1, tries: goesOn ? 1 : 0 }
            : { reads: 2 + (again ?? 2), tries: 1 + (again ?? 2) }),
        });
      }),
    { runs: 1, regressions: every },
  ),
});
