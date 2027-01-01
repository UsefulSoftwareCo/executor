import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { busyApp, createWhileErasing, otherApp, removedApps } from "../testing/removed-apps.ts";
import declarations from "./removed-apps.verifies.ts";

const nothing = [0, 0, 0, 0, 0];
const whole = (rows: number) => [rows, rows, rows, rows, 1];

tests(declarations, {
  "a-busy-app-goes-in-groups": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* removedApps();
        yield* host.save(busyApp, 450);
        yield* host.saveUnfinished(busyApp);
        yield* host.save(otherApp, 10);
        expect(yield* host.remove(busyApp)).toMatchObject({ _tag: "Success" });
        expect(yield* host.present(busyApp)).toBe(false);
        expect(yield* host.largestDeletes).toEqual({ executor_scheduled_runs: 3 });
        expect(yield* host.left(busyApp)).toEqual(whole(450));
        expect(yield* host.readingPass).toBe("Success");
        expect(yield* host.left(busyApp)).toEqual(nothing);
        expect(yield* host.reads).toMatchObject({
          executor_scheduled_runs: ["Limit", "executor_scheduled_runs_app_started"],
          executor_workflow_runs: ["Limit", "executor_workflow_runs_scope_key"],
        });
        expect(yield* host.largestDeletes).toEqual({
          executor_scheduled_runs: 200,
          executor_workflow_runs: 200,
          executor_tool_search: 100,
          executor_tool_search_definitions: 200,
        });
        expect(yield* host.left(otherApp)).toEqual(whole(10));
        yield* host.saveLateRun(busyApp);
        expect(yield* host.pass()).toBe("Success");
        expect(yield* host.left(busyApp)).toEqual(nothing);
        expect(yield* host.records).toEqual([busyApp]);
        yield* host.age("2 hours");
        expect(yield* host.pass()).toBe("Success");
        expect(yield* host.records).toEqual([]);
        expect(yield* host.present(otherApp)).toBe(true);
      }),
    { runs: 1 },
  ),
  "a-removal-that-is-not-recorded-changes-nothing": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* removedApps();
        yield* host.save(busyApp, 10);
        yield* host.saveUnfinished(busyApp);
        yield* host.refuseRecords;
        expect(yield* host.remove(busyApp)).toMatchObject({ _tag: "Failure" });
        expect(yield* host.present(busyApp)).toBe(true);
        expect(yield* host.records).toEqual([]);
        expect(yield* host.pass()).toBe("Success");
        expect(yield* host.left(busyApp)).toEqual([13, 10, 10, 10, 1]);
      }),
    { runs: 1 },
  ),
  "only-recorded-removals-are-erased": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* removedApps();
        yield* host.save("app_vanished_long_ago", 10);
        yield* host.save("app_being_created", 10);
        yield* host.save(otherApp, 10);
        yield* host.save(busyApp, 10);
        yield* host.beginOrganizationRemoval;
        expect(yield* host.pass()).toBe("Success");
        for (const app of ["app_vanished_long_ago", "app_being_created", otherApp, busyApp])
          expect(yield* host.left(app)).toEqual(whole(10));
        expect(yield* host.remove(busyApp)).toMatchObject({ _tag: "Success" });
        expect(yield* host.pass()).toBe("Success");
        expect(yield* host.left(busyApp)).toEqual(nothing);
        for (const app of ["app_vanished_long_ago", "app_being_created", otherApp])
          expect(yield* host.left(app)).toEqual(whole(10));
      }),
    { runs: 1 },
  ),
  "an-app-that-exists-loses-nothing": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* removedApps();
        yield* host.save(busyApp, 450);
        yield* host.record(busyApp);
        yield* host.age("2 days");
        expect(yield* host.pass()).toBe("Success");
        expect(yield* host.left(busyApp)).toEqual(whole(450));
        expect(yield* host.records).toEqual([busyApp]);
        expect(yield* host.remove(busyApp)).toMatchObject({ _tag: "Success" });
        expect(yield* host.passWhileAppReturns(busyApp, 1)).toBe("Success");
        expect(yield* host.present(busyApp)).toBe(true);
        expect(yield* host.left(busyApp)).toEqual([250, 450, 450, 450, 1]);
        expect(yield* host.pass()).toBe("Success");
        expect(yield* host.left(busyApp)).toEqual([250, 450, 450, 450, 1]);
        expect(yield* host.records).toEqual([busyApp]);
      }),
    { runs: 1 },
  ),
  "an-app-being-created-loses-nothing": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* createWhileErasing("app")).toEqual({ waited: true, earlier: 450, own: 1 });
        expect(yield* createWhileErasing("job")).toEqual({ waited: true, earlier: 250, own: 1 });
      }).pipe(TestClock.withLive),
    { runs: 1 },
  ),
  "a-stopped-pass-is-continued": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* removedApps("hosted_tool_calls");
        yield* host.save(busyApp, 450);
        expect(yield* host.remove(busyApp)).toMatchObject({ _tag: "Success" });
        expect(yield* host.passDuringVacuum).toBe("Success");
        expect(yield* host.left(busyApp)).toEqual(whole(450));
        expect(yield* host.failingPass(1)).toBe("Failure");
        expect(yield* host.left(busyApp)).toEqual([250, 450, 450, 450, 1]);
        yield* host.age("2 hours");
        expect(yield* host.pass({ rowsPerPass: 700 })).toBe("Success");
        expect(yield* host.left(busyApp)).toEqual([0, 0, 450, 450, 1]);
        expect(yield* host.records).toEqual([busyApp]);
        expect(yield* host.pass()).toBe("Success");
        expect(yield* host.left(busyApp)).toEqual(nothing);
        expect(yield* host.records).toEqual([]);
      }),
    { runs: 1 },
  ),
});
