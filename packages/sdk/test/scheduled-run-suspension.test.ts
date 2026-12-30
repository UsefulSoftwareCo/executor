import { expect } from "@effect/vitest";
import { makeControlledClock, property, tests } from "@executor-js/lab";
import { Clock, Effect, Exit, Layer } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { pgliteLayer } from "fumadb-effect/pglite";
import { AppSlug } from "../src/contracts/app-slug.ts";
import { ScheduledRunId, ScheduleId } from "../src/contracts/schedules.ts";
import {
  ApprovalRequestId,
  AppCodeId,
  AppId,
  BuildId,
  OwnerId,
  StorageError,
  ToolName,
  VersionId,
} from "../src/contracts/shared.ts";
import { database } from "../src/implementation/database.ts";
import { hostCrypto } from "../src/implementation/host-crypto.ts";
import { makeSchedules } from "../src/implementation/schedules.ts";
import { makeExecutorStorage } from "../src/implementation/storage.ts";
import declarations from "./scheduled-run-suspension.verifies.ts";

const hour = 3_600_000;
const app = AppId.make("app_one");
const owner = OwnerId.make("owner");
const code = AppCodeId.make("code_one");
const version = VersionId.make("dpl_one");
const schedule = ScheduleId.make("sch_one");
const answered = ScheduledRunId.make("run_answered");
const timing = { kind: "interval", milliseconds: hour } as const;

const unused = (): never => {
  throw new Error("This schedule neither pauses for approval nor stores a credential.");
};

tests(declarations, {
  "nothing-runs-while-suspended": property(
    {},
    () =>
      Effect.gen(function* () {
        const clock = yield* makeControlledClock(hour);
        yield* Effect.gen(function* () {
          const storage = yield* makeExecutorStorage({ provider: "postgresql" });
          yield* storage.migrate;
          const db = database(storage);
          yield* db.create("deployments", {
            id: version,
            code,
            owner,
            build: BuildId.make("bld_one"),
            requirements: { accounts: {} },
            createdAt: new Date(0),
            sourceCommit: null,
            fileCount: 1,
          });
          yield* db.create("apps", {
            id: app,
            code,
            repository: null,
            owner,
            name: "One",
            activeDeployment: version,
            copiedFrom: null,
            createdAt: new Date(0),
            slug: AppSlug.make("one"),
          });
          yield* db.create("schedules", {
            id: schedule,
            app,
            owner,
            name: "hourly",
            actor: null,
            timing,
            enabled: true,
            approvalMode: "automatic",
            nextAt: new Date(hour),
            activeRun: null,
            revision: "saved",
          });
          let accountsRead = 0;
          let calls = 0;
          const { dispatcher } = makeSchedules(
            storage,
            { get: unused },
            {
              accountNeedingReconnect: () =>
                Effect.sync(() => {
                  accountsRead += 1;
                  return undefined;
                }),
              scheduled: () =>
                Effect.succeed({
                  version,
                  items: [
                    {
                      name: "hourly",
                      scope: "app",
                      timing,
                      tool: ToolName.make("sync"),
                      input: {},
                    },
                  ],
                }),
              call: () =>
                Effect.sync(() => {
                  calls += 1;
                  return { status: "completed", toolError: false };
                }),
              resume: unused,
            } as unknown as Parameters<typeof makeSchedules>[2],
            { encrypt: unused, decrypt: unused } as unknown as Parameters<typeof makeSchedules>[3],
            yield* hostCrypto,
            undefined,
          );
          const after = (answers: ReadonlyArray<boolean | "unread">) =>
            Effect.gen(function* () {
              accountsRead = 0;
              calls = 0;
              const left = [...answers];
              const exit = yield* Effect.exit(
                dispatcher.run({
                  runner: "cloud",
                  authorize: () => Effect.void,
                  suspended: () =>
                    Effect.suspend(() => {
                      const answer = left.shift() ?? unused();
                      return answer === "unread"
                        ? Effect.fail(new StorageError())
                        : Effect.succeed(answer);
                    }),
                  work: { schedule },
                }),
              );
              const saved = yield* db.findFirst("schedules", {
                where: (b) => b("id", "=", schedule),
              });
              return {
                ran: Exit.isSuccess(exit),
                accountsRead,
                calls,
                runs: (yield* db.findMany("scheduledRuns", {})).length,
                enabled: saved?.enabled,
                active: saved?.activeRun,
                nextAt: saved?.nextAt?.getTime(),
              };
            });
          const waits = { ran: true, calls: 0, runs: 0, enabled: true, active: null };

          expect(yield* after([true])).toEqual({ ...waits, accountsRead: 0, nextAt: 2 * hour });
          yield* clock.advance(hour);
          expect(yield* after([false, true])).toEqual({
            ...waits,
            accountsRead: 1,
            nextAt: 3 * hour,
          });
          yield* clock.advance(hour);
          for (const answers of [["unread"], [false, "unread"]] as const)
            expect(yield* after(answers)).toEqual({
              ...waits,
              ran: false,
              accountsRead: answers.length - 1,
              nextAt: 3 * hour,
            });
          expect(yield* after([false, false])).toEqual({
            ...waits,
            accountsRead: 1,
            calls: 1,
            runs: 1,
            nextAt: 4 * hour,
          });

          yield* db.create("scheduledRuns", {
            id: answered,
            scheduleId: schedule,
            app,
            owner,
            name: "hourly",
            status: "ready",
            scheduledAt: new Date(3 * hour),
            startedAt: new Date(3 * hour),
            finishedAt: null,
            requestId: ApprovalRequestId.make("apr_one"),
            expiresAt: new Date(9 * hour),
            failure: null,
            runner: "cloud",
            revision: "answered",
            answer: "accept",
          });
          const resumed = (answer: Effect.Effect<boolean, StorageError>) =>
            Effect.gen(function* () {
              yield* Effect.exit(
                dispatcher.run({
                  runner: "cloud",
                  authorize: () => Effect.void,
                  suspended: () => answer,
                  work: { run: answered },
                }),
              );
              const saved = yield* db.findFirst("scheduledRuns", {
                where: (b) => b("id", "=", answered),
              });
              return { status: saved?.status, failure: saved?.failure };
            });
          expect(yield* resumed(Effect.fail(new StorageError()))).toEqual({
            status: "ready",
            failure: null,
          });
          expect(yield* resumed(Effect.succeed(true))).toEqual({
            status: "cancelled",
            failure: "OwnerSuspended",
          });
        }).pipe(
          Effect.provide(
            Layer.mergeAll(pgliteLayer(), Digest.layerWebCrypto, SecureRandom.layerWebCrypto),
          ),
          Effect.provideService(Clock.Clock, clock.clock),
        );
      }),
    { runs: 1 },
  ),
});
