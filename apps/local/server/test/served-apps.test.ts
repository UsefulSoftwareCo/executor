import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { localListReads, localServedApps, localShownReads } from "../testing/served-apps.ts";
import declarations from "./served-apps.verifies.ts";

tests(declarations, {
  "a-limited-grant-reads-only-its-apps": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* localServedApps(["app_one_new"])).toEqual({
          served: ["app_one_new"],
          asked: ["app_one_new"],
        });
        expect(yield* localServedApps(["app_one_today", "app_one_both"])).toEqual({
          served: [],
          asked: [],
        });
        expect(yield* localServedApps("every app")).toEqual({
          served: ["app_one_new", "app_two_new"],
          asked: ["app_one_new", "app_one_undeployed", "app_two_new", "app_two_undeployed"],
        });
      }),
    { runs: 1 },
  ),
  "a-list-starts-from-the-granted-apps": property(
    {},
    () =>
      Effect.gen(function* () {
        const reads = [
          { apps: ["app_one_today", "app_one_both"], asked: [], statements: 1 },
          { apps: ["app_one_undeployed"], asked: [["app_one_undeployed"]], statements: 2 },
          { apps: ["app_one_new"], asked: [["app_one_new"], ["app_one_new"]], statements: 4 },
        ];
        for (const { apps, ...expected } of reads)
          for (const list of yield* localListReads(apps)) expect(list).toEqual(expected);
      }),
    { runs: 1 },
  ),
  "a-running-app-answers-what-it-declares": property(
    {},
    () =>
      Effect.gen(function* () {
        const reads = [
          "version",
          "tools",
          "index",
          "skills",
          "bundle",
          "schedules",
          "webhooks",
          "workflows",
        ];
        const all = (outcome: string) => Object.fromEntries(reads.map((name) => [name, outcome]));
        const { unread: _unread, ...answers } = yield* localShownReads;
        expect(answers).toEqual({
          guide: { content: "Follow it.", operation: "read" },
          running: all("answered"),
          undeployed: all("AppNotDeployed"),
          unchanged: true,
        });
      }),
    { runs: 1 },
  ),
  "a-failed-read-is-not-called-undeployed": property(
    {},
    () =>
      Effect.gen(function* () {
        const { unread } = yield* localShownReads;
        expect(Object.keys(unread)).toHaveLength(8);
        for (const [read, outcome] of Object.entries(unread))
          expect(outcome, read).toBe("StorageError");
      }),
    { runs: 1 },
  ),
});
