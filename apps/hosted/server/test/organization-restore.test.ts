import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import {
  accountDeletedDuringHold,
  answerToEarlierDeletion,
  dueHolds,
  manyDueHolds,
  restoreWhile,
  whoCanDelete,
  whoCanErase,
  whoCanRestore,
} from "../testing/organization-restore.ts";
import declarations from "./organization-restore.verifies.ts";

tests(declarations, {
  "only-an-owner-holds-and-restores": property(
    {},
    () =>
      Effect.gen(function* () {
        const refused = { listed: [], restored: false, returned: false };
        expect(yield* whoCanRestore).toEqual({
          usr_owner: {
            listed: [{ id: "org_gone", name: "Gone", slug: "gone", thisDeletion: true }],
            restored: true,
            returned: true,
          },
          usr_admin: refused,
          usr_other: refused,
          usr_unknown: refused,
        });
        expect(yield* whoCanDelete).toEqual(["usr_owner"]);
      }),
    { runs: 1 },
  ),
  "only-a-hold-is-restored": property(
    {},
    () =>
      Effect.gen(function* () {
        for (const status of ["erasing", "running", "done"] as const)
          expect(yield* restoreWhile(status)).toEqual({
            listed: 0,
            restored: false,
            erased: false,
            kept: true,
          });
        expect(yield* answerToEarlierDeletion).toEqual({
          earlierErases: false,
          earlierRestores: false,
          stillHeld: true,
          laterRestores: true,
        });
      }),
    { runs: 1 },
  ),
  "an-owner-erases-a-hold-early": property(
    {},
    () =>
      Effect.gen(function* () {
        const refused = { status: "held", due: false, newRun: false, restored: false };
        expect(yield* whoCanErase).toEqual({
          usr_owner: { status: "erasing", due: true, newRun: true, restored: false },
          usr_admin: refused,
          usr_other: refused,
          usr_unknown: refused,
        });
      }),
    { runs: 1 },
  ),
  "the-last-owner-leaves-nothing-on-hold": property(
    {},
    () =>
      Effect.gen(function* () {
        const gone = "org_gone delete";
        const other = "org_other delete";
        for (const [person, before, expected] of [
          [
            "usr_owner",
            "nothing",
            { previewed: [gone, other], deleted: true, held: "erasing", other: "running" },
          ],
          [
            "usr_owner",
            "second-owner",
            {
              previewed: ["org_gone leave", other],
              deleted: true,
              held: "held",
              other: "running",
            },
          ],
          [
            "usr_admin",
            "nothing",
            { previewed: [other], deleted: true, held: "held", other: "running" },
          ],
          [
            "usr_owner",
            "restored",
            { previewed: [gone, other], deleted: false, held: "live", other: "live" },
          ],
          [
            "usr_owner",
            "held-again-with-second-owner",
            { previewed: [gone, other], deleted: true, held: "held", other: "running" },
          ],
          [
            "usr_owner",
            "deletion-fails",
            { previewed: [gone, other], deleted: false, held: "held", other: "running" },
          ],
          [
            "usr_owner",
            "restored-while-leaving",
            { previewed: [gone, other], deleted: true, held: "running", other: "running" },
          ],
          [
            "usr_owner",
            "restored-without-second-owner",
            { previewed: ["org_gone leave", other], deleted: false, held: "live", other: "live" },
          ],
          [
            "usr_owner",
            "without-second-owner",
            {
              previewed: ["org_gone leave", other],
              deleted: true,
              held: "erasing",
              other: "running",
            },
          ],
        ] as const)
          expect({ before, ...(yield* accountDeletedDuringHold({ person, before })) }).toEqual({
            before,
            checked: ["organization:org_other"],
            ...expected,
          });
      }),
    { runs: 1 },
  ),
  "a-hold-is-erased-when-due": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* dueHolds).toEqual([
          { organization_id: "org_due", status: "erasing", restartable: true, fresh: true },
          { organization_id: "org_early", status: "held", restartable: false, fresh: false },
          { organization_id: "org_later", status: "held", restartable: false, fresh: false },
          { organization_id: "org_old", status: "running", restartable: false, fresh: false },
        ]);
      }),
    { runs: 1 },
  ),
  "due-holds-are-erased-a-few-at-a-time": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* manyDueHolds).toEqual({
          first: 5,
          longestOverdue: ["org_101", "org_102", "org_103", "org_104", "org_105"],
          sameHour: 5,
          nextHour: 10,
          sameDay: 100,
          stillErasing: 100,
          justFinished: 0,
          dayAfter: 5,
        });
      }),
    { runs: 1 },
  ),
});
