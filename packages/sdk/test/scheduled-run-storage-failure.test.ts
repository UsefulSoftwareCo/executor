import { expect } from "@effect/vitest";
import { makeControlledClock, property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { ScheduleId } from "../src/contracts/schedules.ts";
import { OwnerId, StorageError, ToolName } from "../src/contracts/shared.ts";
import { hostCrypto } from "../src/implementation/host-crypto.ts";
import { makeSchedules } from "../src/implementation/schedules.ts";
import type { ExecutorDatabase } from "../src/implementation/storage.ts";
import {
  accountOf,
  backgroundApp,
  backgroundApps,
  backgroundDatabase,
  openBackgroundStorage,
  providers,
  versionOf,
} from "../testing/background-apps.ts";
import declarations from "./scheduled-run-storage-failure.verifies.ts";

const hour = 3_600_000;
const schedule = ScheduleId.make("sch_one");
const timing = { kind: "interval", milliseconds: hour } as const;
const linked = (requirement: string) =>
  Effect.succeed([{ requirement, account: accountOf("desk"), provider: providers.current }]);
const unused = (): never => {
  throw new Error("This schedule neither pauses for approval nor reads credentials.");
};

tests(declarations, {
  "stays-on": property(
    { first: Schema.Literals(["storage fails", "no longer defined"]) },
    ({ first }) =>
      Effect.gen(function* () {
        const clock = yield* makeControlledClock(hour);
        const storage = yield* openBackgroundStorage;
        const { db } = yield* backgroundApps({ owner: "owner_acme", storage });
        yield* db.updateMany("apps", {
          where: (b) => b("id", "=", backgroundApp),
          set: { activeDeployment: versionOf(backgroundApp, "inactive") },
        });
        yield* db.create("schedules", {
          id: schedule,
          app: backgroundApp,
          owner: OwnerId.make("owner_acme"),
          name: "daily",
          actor: null,
          timing,
          enabled: true,
          approvalMode: "automatic",
          nextAt: new Date(hour),
          activeRun: null,
          revision: "saved",
        });

        let failing = first === "storage fails";
        const failsOnce = {
          ...storage,
          orm: (version: Parameters<ExecutorDatabase["orm"]>[0]) =>
            new Proxy(storage.orm(version), {
              get: (target, key, receiver) =>
                key !== "updateMany"
                  ? Reflect.get(target, key, receiver)
                  : (
                      table: "schedules",
                      change: { readonly set: Readonly<Record<string, unknown>> },
                    ) => {
                      if (!failing || Object.keys(change.set).join() !== "nextAt")
                        return target.updateMany(table, change as never);
                      failing = false;
                      return Effect.fail(new StorageError());
                    },
            }),
        } as ExecutorDatabase;
        const called: Array<number> = [];
        const { dispatcher } = makeSchedules(
          failsOnce,
          { get: unused },
          {
            accountNeedingReconnect: () => Effect.succeed(undefined),
            scheduled: () =>
              Effect.succeed({
                version: versionOf(backgroundApp, "inactive"),
                items:
                  first === "no longer defined"
                    ? []
                    : [
                        {
                          name: "daily",
                          scope: "app",
                          timing,
                          tool: ToolName.make("sync"),
                          input: {},
                        },
                      ],
              }),
            call: () =>
              Effect.map(clock.now, (now) => {
                called.push(now);
                return { status: "completed", toolError: false };
              }),
            resume: unused,
          } as unknown as Parameters<typeof makeSchedules>[2],
          { encrypt: unused, decrypt: unused } as unknown as Parameters<typeof makeSchedules>[3],
          yield* hostCrypto,
          {
            appLinks: () => linked("team"),
            userLinks: () => linked("own"),
          } as unknown as Parameters<typeof makeSchedules>[5],
        );
        const seen = [];
        for (const _ of ["first time", "next time"]) {
          yield* dispatcher.tick({
            runner: "runner",
            maxCandidates: 1,
            authorize: () => Effect.void,
            execute: (operation) => operation,
          });
          const saved = yield* db.findFirst("schedules", {
            where: (b) => b("id", "=", schedule),
          });
          seen.push({ enabled: saved?.enabled, nextAt: saved?.nextAt?.getTime() ?? null });
          yield* clock.advance(hour);
        }
        const runs = yield* db.findMany("scheduledRuns", { orderBy: ["startedAt", "asc"] });

        if (first === "storage fails") {
          expect(seen).toEqual([
            { enabled: true, nextAt: 2 * hour },
            { enabled: true, nextAt: 3 * hour },
          ]);
          expect(runs.map(({ failure }) => failure)).toEqual(["StorageError", null]);
          expect(called).toEqual([2 * hour]);
        } else {
          expect(seen).toEqual([
            { enabled: false, nextAt: null },
            { enabled: false, nextAt: null },
          ]);
          expect(runs.map(({ failure }) => failure)).toEqual(["ScheduleNotFound"]);
          expect(called).toEqual([]);
        }
      }).pipe(Effect.provide(backgroundDatabase)),
    {
      runs: 1,
      regressions: {
        "the first write after the claim fails once": { first: "storage fails" },
        "the app no longer defines the schedule": { first: "no longer defined" },
      },
    },
  ),
});
