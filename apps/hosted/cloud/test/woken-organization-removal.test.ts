import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { woken } from "../testing/woken-organization-removal.ts";
import declarations from "./woken-organization-removal.verifies.ts";

tests(declarations, {
  "a-finished-removal-wakes-on-a-newer-version": property(
    {},
    () =>
      Effect.gen(function* () {
        for (const mode of ["records", "held", "all", "paused"] as const) {
          const end = { touched: [], cancelled: true, ended: true };
          expect({
            mode,
            ...(yield* woken({ mode, removal: "done", began: "before-app-data" })),
          }).toEqual({
            mode,
            ran: ["start-emails", "remember-apps", "cancel-billing-again"],
            ...end,
          });
          expect({
            mode,
            ...(yield* woken({ mode, removal: "done", began: "on-this-version" })),
          }).toEqual({ mode, ran: ["cancel-billing-again"], ...end });
        }
        for (const [removal, touched] of [
          ["running", ["database"]],
          ["erasing", ["database"]],
          ["held", []],
          ["missing", ["held"]],
          ["unread", []],
        ] as const)
          expect({
            removal,
            ...(yield* woken({ mode: "all", removal, began: "before-app-data" })),
          }).toEqual({
            removal,
            ran: ["start-emails", "remember-apps"],
            touched,
            cancelled: false,
            ended: false,
          });
      }),
    { runs: 1 },
  ),
});
