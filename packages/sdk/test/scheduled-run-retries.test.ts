import { expect } from "@effect/vitest";
import { makeControlledClock, property, tests } from "@executor-js/lab";
import { Deferred, Effect, Layer, Schema } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { pgliteLayer } from "fumadb-effect/pglite";
import { ScheduleId } from "../src/contracts/schedules.ts";
import { AppSlug } from "../src/contracts/app-slug.ts";
import {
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
import declarations from "./scheduled-run-retries.verifies.ts";

const Stop = Schema.Struct({
  at: Schema.Literals(["preparing", "calling"]),
  how: Schema.Literals(["crash", "shutdown"]),
  changed: Schema.Boolean,
});
type Stop = typeof Stop.Type;

const app = AppId.make("app_one");
const owner = OwnerId.make("owner");
const code = AppCodeId.make("code_one");
const version = VersionId.make("dpl_one");
const schedule = ScheduleId.make("sch_one");
const hour = 3_600_000;
const timing = { kind: "interval", milliseconds: hour } as const;

const unused = (): never => {
  throw new Error("This schedule neither pauses for approval nor uses an account.");
};

tests(declarations, {
  "unstarted-occurrence": property(
    { stops: Schema.Array(Stop).check(Schema.isBetweenLength(0, 3)) },
    ({ stops }) =>
      Effect.gen(function* () {
        const clock = yield* makeControlledClock(hour);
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
        const called: number[] = [];
        const runner = (stop?: Stop["at"]) =>
          Effect.gen(function* () {
            const reached = yield* Deferred.make<void>();
            const resume = yield* Deferred.make<void>();
            const hang = Deferred.succeed(reached, undefined).pipe(
              Effect.andThen(Deferred.await(resume)),
            );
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
                  const active = yield* db.findFirst("scheduledRuns", {
                    where: (b) => b("status", "=", "running"),
                  });
                  called.push(active === null ? -1 : active.scheduledAt.getTime());
                  if (stop === "calling") yield* hang;
                  return { status: "completed", toolError: false };
                }),
              resume: unused,
            };
            const { dispatcher } = makeSchedules(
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
              recover: dispatcher.recover("runner"),
              tick: dispatcher.tick({
                runner: "runner",
                maxCandidates: 1,
                authorize: () => Effect.void,
                execute: (operation) => operation,
              }),
            };
          });
        const settings = db
          .findFirst("schedules", { where: (b) => b("id", "=", schedule) })
          .pipe(Effect.map((row) => row?.nextAt?.getTime()));

        const expected: { scheduledAt: number; failure: string | null }[] = [];
        const expectedCalls: number[] = [];
        let due = hour;
        let retried = false;
        for (const { at, how, changed } of stops) {
          yield* clock.advance(Math.max(0, due - (yield* clock.now)));
          const old = yield* runner(at);
          const shutdown = yield* Deferred.make<void>();
          const oldTickEnded = yield* Deferred.make<void>();
          const recoverWhileOldRunnerHangs = Effect.gen(function* () {
            yield* old.reached;
            if (changed)
              yield* db.updateMany("schedules", {
                where: (b) => b("id", "=", schedule),
                set: { revision: `changed-${expected.length}` },
              });
            yield* clock.advance(1_000);
            if (how === "shutdown") {
              yield* Deferred.succeed(shutdown, undefined);
              yield* Deferred.await(oldTickEnded);
            }
            const next = yield* runner();
            yield* next.recover;
            yield* old.resume;
          });
          const oldTick =
            how === "shutdown" ? Effect.raceFirst(old.tick, Deferred.await(shutdown)) : old.tick;
          yield* Effect.all(
            [
              oldTick.pipe(Effect.ensuring(Deferred.succeed(oldTickEnded, undefined))),
              recoverWhileOldRunnerHangs,
            ],
            { concurrency: 2 },
          );

          const again: boolean = at === "preparing" && !retried && !changed;
          expected.push({
            scheduledAt: due,
            failure:
              at === "preparing"
                ? "RunnerStoppedBeforeStart"
                : how === "crash"
                  ? "RunnerStopped"
                  : "Interrupted",
          });
          if (at === "calling") expectedCalls.push(due);
          if (!again) due = (yield* clock.now) - 1_000 + hour;
          retried = again;
          expect(yield* settings).toBe(due);
        }
        yield* clock.advance(Math.max(0, due - (yield* clock.now)));
        const last = yield* runner();
        yield* last.recover;
        yield* last.tick;
        expected.push({ scheduledAt: due, failure: null });
        expectedCalls.push(due);

        const runs = yield* db.findMany("scheduledRuns", { orderBy: ["startedAt", "asc"] });
        expect(
          runs.map(({ scheduledAt, failure }) => ({ scheduledAt: scheduledAt.getTime(), failure })),
        ).toEqual(expected);
        expect(runs.at(-1)?.status).toBe("succeeded");
        expect(called).toEqual(expectedCalls);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(pgliteLayer(), SecureRandom.layerWebCrypto, Digest.layerWebCrypto),
        ),
      ),
    {
      runs: 3,
      regressions: {
        "a crash before the tool is called": {
          stops: [{ at: "preparing", how: "crash", changed: false }],
        },
        "a crash after the tool is called": {
          stops: [{ at: "calling", how: "crash", changed: false }],
        },
        "a schedule that keeps stopping its runner": {
          stops: [
            { at: "preparing", how: "crash", changed: false },
            { at: "preparing", how: "shutdown", changed: false },
            { at: "preparing", how: "crash", changed: false },
          ],
        },
        "settings changed during the run": {
          stops: [{ at: "preparing", how: "crash", changed: true }],
        },
      },
    },
  ),
});
