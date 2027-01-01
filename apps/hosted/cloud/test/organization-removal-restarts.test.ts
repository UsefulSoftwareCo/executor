import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { dailyReports } from "../testing/daily-reports.ts";
import { removalRestarts } from "../testing/organization-removal-restarts.ts";
import declarations from "./organization-removal-restarts.verifies.ts";

const Saved = Schema.Struct({
  instance: Schema.Literals(["restartable", "earlier"]),
  run: Schema.Literals(["errored", "running", "terminated", "complete", "missing"]),
  status: Schema.Literals(["held", "erasing", "running", "done"]),
  minutesAgo: Schema.Literals([5, 90, 60_000]),
});

const failed = { run: "errored", status: "running", minutesAgo: 60_000 } as const;

tests(declarations, {
  "only-failed-restartable-removals": property(
    { others: Schema.Array(Saved).check(Schema.isMaxLength(8)) },
    ({ others }) =>
      Effect.gen(function* () {
        const saved = [
          { ...failed, instance: "earlier" as const },
          { ...failed, instance: "restartable" as const },
          { ...failed, instance: "earlier" as const, status: "held" as const },
          { ...failed, instance: "restartable" as const, status: "erasing" as const },
          {
            ...failed,
            instance: "restartable" as const,
            status: "erasing" as const,
            minutesAgo: 5 as const,
          },
          ...others,
        ];
        const restarted = saved.flatMap((removal, index) =>
          (removal.status === "held" ||
            ((removal.status === "running" || removal.status === "erasing") &&
              removal.instance === "restartable")) &&
          removal.run === "errored" &&
          removal.minutesAgo > 60
            ? [index]
            : [],
        );
        for (const reports of ["work", "fail"] as const)
          expect(yield* removalRestarts(saved, reports)).toEqual(restarted);
      }),
    { runs: 5 },
  ),
  "late-erase-is-reported": property(
    {},
    () =>
      Effect.gen(function* () {
        const days = (count: number) => count * 24;
        const onTime = [
          { id: "org_held", status: "held", deletedHoursAgo: days(3), dueHoursAgo: -days(11) },
          { id: "org_today", status: "held", deletedHoursAgo: days(14) + 23, dueHoursAgo: 23 },
          { id: "org_slow", status: "erasing", deletedHoursAgo: days(14) + 23, dueHoursAgo: 1 },
          { id: "org_by_hand", status: "erasing", deletedHoursAgo: days(5), dueHoursAgo: 23 },
          {
            id: "org_done",
            status: "done",
            deletedHoursAgo: days(15),
            dueHoursAgo: 23,
            finishedHoursAgo: 1,
          },
          {
            id: "org_reported_before",
            status: "done",
            deletedHoursAgo: days(20),
            dueHoursAgo: days(3),
            finishedHoursAgo: 26,
          },
        ] as const;
        expect(yield* dailyReports({ erases: onTime })).toEqual([]);
        expect(
          yield* dailyReports({
            erases: [
              ...onTime,
              { id: "org_stuck", status: "held", deletedHoursAgo: days(17), dueHoursAgo: days(3) },
              { id: "org_late", status: "erasing", deletedHoursAgo: days(15) + 1, dueHoursAgo: 1 },
              {
                id: "org_finished_late",
                status: "done",
                deletedHoursAgo: days(15) + 2,
                dueHoursAgo: 23,
                finishedHoursAgo: 0,
              },
              { id: "org_hung", status: "erasing", deletedHoursAgo: days(5), dueHoursAgo: 25 },
            ],
          }),
        ).toEqual([
          {
            type: "OrganizationEraseLate",
            value:
              "4 deleted organizations are or were more than a day past the date to be erased: org_stuck, org_finished_late, org_late, org_hung",
          },
        ]);
      }),
    { runs: 1 },
  ),
  "missing-owner-is-reported": property(
    {},
    () =>
      Effect.gen(function* () {
        const owned = [
          ["org_alone", "owner"],
          ["org_team", "admin"],
          ["org_team", "owner"],
          ["org_erasing", "admin"],
        ] as const;
        const erases = [
          { id: "org_erasing", status: "erasing", deletedHoursAgo: 1, dueHoursAgo: 0 },
          { id: "org_held", status: "held", deletedHoursAgo: 1, dueHoursAgo: -335 },
        ] as const;
        expect(yield* dailyReports({ erases, members: owned })).toEqual([]);
        expect(
          yield* dailyReports({
            erases,
            members: [
              ...owned,
              ["org_left", "admin"],
              ["org_left", "member"],
              ["org_held", "admin"],
            ],
          }),
        ).toEqual([
          {
            type: "OrganizationWithoutOwner",
            value: "2 organizations have members but no owner: org_held, org_left",
          },
        ]);
      }),
    { runs: 1 },
  ),
});
