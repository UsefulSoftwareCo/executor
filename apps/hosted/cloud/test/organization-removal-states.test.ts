import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { removalStates } from "../testing/organization-removal-states.ts";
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
});
