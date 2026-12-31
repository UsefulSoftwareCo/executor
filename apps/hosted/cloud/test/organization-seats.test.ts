import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { checkSeats } from "../testing/organization-seats.ts";
import declarations from "./organization-seats.verifies.ts";

const completed = { outcome: "completed" };
const seats = (usage: number) => ({ usage, seatPlan: true });

tests(declarations, {
  "ended-plan-is-told-once": property(
    {},
    () =>
      Effect.gen(function* () {
        const days = yield* checkSeats({ org_a: seats(0), org_b: seats(2) }, [
          { org_a: "no plan" },
          {},
          { org_a: seats(0) },
        ]);
        expect(days).toEqual([
          { outcome: completed, sent: ["org_a"], ended: [], unchecked: [] },
          { outcome: completed, sent: [], ended: ["org_a"], unchecked: [] },
          { outcome: completed, sent: [], ended: [], unchecked: [] },
          { outcome: completed, sent: ["org_a"], ended: [], unchecked: [] },
        ]);
      }),
    { runs: 1 },
  ),
  "others-are-still-checked": property(
    {},
    () =>
      Effect.gen(function* () {
        const failure = "BillingUnavailable";
        expect(
          yield* checkSeats({ org_a: "unavailable", org_b: seats(0), org_c: seats(0) }, [
            { org_b: "unavailable", org_c: "unavailable" },
          ]),
        ).toEqual([
          {
            outcome: { outcome: "partial", failure },
            sent: ["org_b", "org_c"],
            ended: [],
            unchecked: ["org_a"],
          },
          {
            outcome: { outcome: "failed", failure },
            sent: [],
            ended: [],
            unchecked: ["org_a", "org_b", "org_c"],
          },
        ]);
      }),
    { runs: 1 },
  ),
});
