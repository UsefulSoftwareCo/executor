import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { deletionWith, eraseWhileHeld, holdRun, savedHold } from "../testing/organization-hold.ts";
import declarations from "./organization-hold.verifies.ts";

tests(declarations, {
  "a-deletion-holds-only-with-a-period": property(
    {},
    () =>
      Effect.gen(function* () {
        const held = { accepted: true, rows: [{ status: "held", removed_by: "usr_owner" }] };
        expect(yield* deletionWith(null, "delete")).toEqual({
          accepted: true,
          rows: [{ status: "running", removed_by: null }],
        });
        expect(yield* deletionWith(null, "hold")).toEqual({ accepted: false, rows: [] });
        expect(yield* deletionWith("14 days", "delete")).toEqual(held);
        expect(yield* deletionWith("14 days", "hold")).toEqual(held);
      }),
    { runs: 1 },
  ),
  "a-hold-is-kept-until-its-date": property(
    {},
    () =>
      Effect.gen(function* () {
        const { rows, ...outcome } = yield* savedHold;
        expect(rows).toEqual([
          { status: "held", removed_by: "usr_owner", finished_at: null, days: 14 },
        ]);
        expect(outcome).toEqual({
          sameHold: true,
          erasesInstead: false,
          newRunAfterRestore: true,
          holdsWhileErased: false,
        });
      }),
    { runs: 1 },
  ),
  "a-hold-ends-only-its-own-billing": property(
    {},
    () =>
      Effect.gen(function* () {
        const first = ["cancel-billing", "cancelled", "start-emails", "waited"];
        const again = "cancel-billing-again";
        for (const during of ["nothing", "erasing"] as const)
          expect(yield* holdRun(during)).toEqual([...first, again, "cancelled again"]);
        for (const during of ["restored", "deleted-again"] as const)
          expect(yield* holdRun(during)).toEqual([...first, again, "left alone"]);
      }),
    { runs: 1 },
  ),
  "a-held-organization-is-never-erased": property(
    {},
    () =>
      Effect.gen(function* () {
        for (const returns of [false, true])
          expect(yield* eraseWhileHeld(returns)).toEqual({
            reached: ["cancel-billing", "cancel-billing"],
            refused: true,
          });
      }),
    { runs: 1 },
  ),
});
