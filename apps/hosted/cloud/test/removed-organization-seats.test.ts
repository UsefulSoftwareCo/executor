import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { seatsSent } from "../testing/removed-organization-seats.ts";
import declarations from "./removed-organization-seats.verifies.ts";

tests(declarations, {
  "nothing-is-sent": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* seatsSent).toEqual({
          candidates: ["org_leaving", "org_live"],
          read: ["org_live", "org_leaving"],
          sent: [["org_live", 2]],
          recorded: [{ organization: "org_live", count: 2 }],
        });
      }),
    { runs: 1 },
  ),
});
