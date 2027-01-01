import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { oneRunCannotStart, removalStates } from "../testing/organization-removal-states.ts";
import declarations from "./organization-removal-states.verifies.ts";

const State = Schema.Literals(["held", "ownerless", "erasing", "running", "done"]);

tests(declarations, {
  "waiting-records-are-left-alone": property(
    { others: Schema.Array(State).check(Schema.isMaxLength(5)) },
    ({ others }) =>
      Effect.gen(function* () {
        const states = [...State.literals, ...others];
        const { outcomes, earlier, migrated, saved, after } = yield* removalStates(states);
        expect(outcomes).toEqual(
          states.map((state, index) => ({
            removed: true,
            started:
              state === "running" || state === "erasing" || state === "ownerless"
                ? [{ organization: `org_${index}` }]
                : state === "held"
                  ? [{ organization: `org_${index}`, held: `run_${index}` }]
                  : [],
            beganAgain: state === "running" || state === "done",
          })),
        );
        expect(migrated).toEqual(earlier);
        expect(after).toEqual(
          saved.map((record, index) =>
            states[index] === "ownerless"
              ? { ...record, status: "erasing", instance_id: `restartable-org_${index}` }
              : record,
          ),
        );
      }),
    { runs: 3 },
  ),
  "a-removal-that-cannot-start-stops-no-other": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* oneRunCannotStart).toEqual({
          started: ["run_org_a", "run_org_c"],
          pending: "some",
          saved: ["org_a", "org_c"],
        });
      }),
    { runs: 1 },
  ),
});
