import { expect } from "@effect/vitest";
import { makeControlledClock, property, tests } from "@executor-js/lab";
import { Clock, Deferred, Effect, Layer, Schema } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { pgliteLayer } from "fumadb-effect/pglite";
import { ScheduleId } from "../src/contracts/schedules.ts";
import { AppSlug } from "../src/contracts/app-slug.ts";
import {
  ApprovalRequestId,
  AppCodeId,
  AppId,
  BuildId,
  OwnerId,
  ToolName,
  VersionId,
} from "../src/contracts/shared.ts";
import { database } from "../src/implementation/database.ts";
import { hostCrypto } from "../src/implementation/host-crypto.ts";
import { makeSchedules } from "../src/implementation/schedules.ts";
import { makeExecutorStorage } from "../src/implementation/storage.ts";
import declarations from "./scheduled-run-leases.verifies.ts";

const Execution = Schema.Struct({
  at: Schema.Literals(["preparing", "calling"]),
  dies: Schema.Boolean,
});

const hour = 3_600_000;
const app = AppId.make("app_one");
const owner = OwnerId.make("owner");
const code = AppCodeId.make("code_one");
const version = VersionId.make("dpl_one");
const schedule = ScheduleId.make("sch_one");
const other = ScheduleId.make("sch_two");
const otherRun = "run_two";
const lease = { milliseconds: 45_000, renewMilliseconds: 10_000 };
const neverRenewed = { ...lease, renewMilliseconds: 1_000 * hour };
const timing = { kind: "interval", milliseconds: hour } as const;

const unused = (): never => {
  throw new Error("This schedule neither pauses for approval nor uses an account.");
};

tests(declarations, {
  "run-kept-while-leased": property(
    { executions: Schema.Array(Execution).check(Schema.isBetweenLength(1, 3)) },
    ({ executions }) =>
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
            name: "daily",
            actor: null,
            timing,
            enabled: true,
            approvalMode: "automatic",
            nextAt: new Date(hour),
            activeRun: null,
            revision: "saved",
          });
          const crypto = yield* hostCrypto;
          const executor = (stop?: "preparing" | "calling") =>
            Effect.gen(function* () {
              const reached = yield* Deferred.make<void>();
              const resume = yield* Deferred.make<void>();
              const hang = Deferred.succeed(reached, undefined).pipe(
                Effect.andThen(Deferred.await(resume)),
              );
              let calls = 0;
              const tools = {
                accountNeedingReconnect: () => Effect.succeed(undefined),
                scheduled: () =>
                  (stop === "preparing" ? hang : Effect.void).pipe(
                    Effect.as({
                      version,
                      items: [
                        {
                          name: "daily",
                          scope: "app",
                          timing,
                          tool: ToolName.make("sync"),
                          input: {},
                        },
                      ],
                    }),
                  ),
                call: () =>
                  Effect.gen(function* () {
                    calls += 1;
                    if (stop === "calling") yield* hang;
                    return { status: "completed", toolError: false };
                  }),
                resume: unused,
              };
              const { dispatcher, operations } = makeSchedules(
                storage,
                { get: unused },
                tools as unknown as Parameters<typeof makeSchedules>[2],
                { encrypt: unused, decrypt: unused } as unknown as Parameters<
                  typeof makeSchedules
                >[3],
                crypto,
                undefined,
              );
              return {
                reached: Deferred.await(reached),
                resume: Deferred.succeed(resume, undefined),
                calls: () => calls,
                dispatcher,
                operations,
              };
            });
          const execute = (
            { dispatcher }: Effect.Success<ReturnType<typeof executor>>,
            held: typeof lease = lease,
          ) =>
            dispatcher.run({
              runner: "cloud",
              authorize: () => Effect.void,
              lease: held,
              work: { schedule },
            });
          const setOther = (enabled: boolean) =>
            db.updateMany("schedules", {
              where: (b) => b("id", "=", other),
              set: { enabled, nextAt: enabled ? new Date(hour) : null },
            });
          yield* db.create("schedules", {
            id: other,
            app,
            owner,
            name: "other",
            actor: null,
            timing,
            enabled: false,
            approvalMode: "automatic",
            nextAt: null,
            activeRun: null,
            revision: "other",
          });
          const readOther = db.findFirst("scheduledRuns", { where: (b) => b("id", "=", otherRun) });
          const statusOfOther = Effect.map(readOther, (row) => row?.status);
          const removeRun = db.deleteMany("scheduledRuns", {
            where: (b) => b("id", "=", otherRun),
          });
          const createRun = (state: { status: "ready" | "running"; answer: "accept" | null }) =>
            db.create("scheduledRuns", {
              id: otherRun,
              scheduleId: other,
              app,
              owner,
              name: "other",
              scheduledAt: new Date(hour),
              startedAt: new Date(hour),
              finishedAt: null,
              requestId: state.answer === null ? null : ApprovalRequestId.make("apr_one"),
              expiresAt: state.answer === null ? null : new Date(1_000 * hour),
              failure: null,
              runner: "cloud",
              revision: "other",
              ...state,
            });
          const nextAt = db
            .findFirst("schedules", { where: (b) => b("id", "=", schedule) })
            .pipe(Effect.map((row) => row?.nextAt?.getTime() ?? 0));
          const runs = db.findMany("scheduledRuns", { orderBy: ["startedAt", "asc"] });

          let retried = false;
          for (const [index, { at, dies }] of executions.entries()) {
            const due = yield* nextAt;
            yield* clock.advance(Math.max(1_000, due - (yield* clock.now)));
            const old = yield* executor(at);
            const replaceCoordinator = Effect.gen(function* () {
              yield* old.reached;

              const again = yield* executor();
              yield* execute(again);
              expect(again.calls()).toBe(0);

              const { dispatcher, operations } = yield* executor();
              const recover = dispatcher
                .recover("cloud", lease)
                .pipe(Effect.andThen(dispatcher.endExpired("cloud")));
              const latest = Effect.map(runs, (rows) => rows[index]);
              yield* recover;
              expect((yield* latest)?.status).toBe("running");
              expect((yield* operations.runs())[0]?.expiresAt).toBeNull();
              const wake = yield* dispatcher.nextWake;
              expect(wake?.getTime()).toBeLessThanOrEqual((yield* clock.now) + lease.milliseconds);
              yield* setOther(true);
              const offered = (maxRunning: number) =>
                Effect.gen(function* () {
                  const found: unknown[] = [];
                  yield* dispatcher.tick({
                    runner: "cloud",
                    maxCandidates: 1,
                    maxRunning,
                    authorize: () => Effect.void,
                    execute: (_operation, work) => Effect.sync(() => void found.push(work)),
                  });
                  return found;
                });
              expect(yield* offered(1)).toEqual([]);
              expect(yield* offered(2)).toEqual([{ schedule: other }]);
              yield* createRun({ status: "ready", answer: "accept" });
              expect(yield* offered(1)).toEqual([]);
              expect(yield* offered(2)).toEqual([{ run: otherRun }]);
              yield* removeRun;
              yield* createRun({ status: "running", answer: null });
              yield* dispatcher.endExpired("cloud");
              expect(yield* statusOfOther).toBe("running");
              yield* removeRun;
              yield* setOther(false);

              yield* clock.advance(lease.milliseconds + 1_000);
              yield* recover;
              expect((yield* latest)?.failure).toBe(
                !dies ? null : at === "preparing" ? "RunnerStoppedBeforeStart" : "RunnerStopped",
              );
              const dueAgain: boolean = dies && at === "preparing" && !retried;
              retried = dueAgain;

              yield* old.resume;
              return { dueAgain, latest };
            });
            const [, { dueAgain, latest }] = yield* Effect.all(
              [execute(old, dies ? neverRenewed : lease), replaceCoordinator],
              { concurrency: 2 },
            );
            expect((yield* latest)?.status).toBe(dies ? "interrupted" : "succeeded");
            expect(old.calls()).toBe(dies && at === "preparing" ? 0 : 1);
            expect(yield* runs).toHaveLength(index + 1);
            if (dueAgain) expect(yield* nextAt).toBe(due);
            else expect(yield* nextAt).toBeGreaterThan(yield* clock.now);
          }
        }).pipe(Effect.provideService(Clock.Clock, clock.clock));
      }).pipe(
        Effect.provide(
          Layer.mergeAll(pgliteLayer(), SecureRandom.layerWebCrypto, Digest.layerWebCrypto),
        ),
      ),
    {
      runs: 3,
      regressions: {
        "a slow run whose coordinator was replaced": {
          executions: [{ at: "calling", dies: false }],
        },
        "an executor that dies while it prepares": {
          executions: [
            { at: "preparing", dies: true },
            { at: "preparing", dies: true },
          ],
        },
        "an executor that dies during the call": { executions: [{ at: "calling", dies: true }] },
      },
    },
  ),
});
