import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Layer, Redacted, Result, Schema } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { pgliteLayer } from "fumadb-effect/pglite";
import {
  scheduledRunPageDefault,
  ScheduledRunId,
  ScheduleId,
  type ListedScheduledRun,
} from "../src/contracts/schedules.ts";
import { AppId, Cursor, OwnerId } from "../src/contracts/shared.ts";
import { createExecutor } from "../src/implementation/create.ts";
import { database } from "../src/implementation/database.ts";
import { markdownRefusals } from "../src/implementation/markdown.ts";
import { memoryBlobStore } from "../src/implementation/memory-blobs.ts";
import { promiseExecutor } from "../src/implementation/promise.ts";
import { runtimeAdapter } from "../src/implementation/runtime.ts";
import { makeExecutorStorage } from "../src/implementation/storage.ts";
import { memoryRepositories } from "../src/testing.ts";
import declarations from "./scheduled-run-pages.verifies.ts";

const appIds = ["app_one", "app_two", "app_three"].map((id) => AppId.make(id));
const Run = Schema.Struct({
  minute: Schema.Literals([0, 1, 2, 3]),
  app: Schema.Literals([0, 1, 2]),
  waiting: Schema.Literals([false, false, true]),
});
const History = Schema.Struct({
  runs: Schema.Array(Run).check(Schema.isBetweenLength(0, 24)),
  limit: Schema.Literals([1, 2, 5, 24]),
  seen: Schema.Literals([1, 2, 3]),
});

const unused = (): never => {
  throw new Error("Listing runs evaluates no app.");
};
const ids = (listed: ReadonlyArray<{ readonly id: ScheduledRunId }>) => listed.map(({ id }) => id);

tests(declarations, {
  "pages-make-the-whole-history": property(
    { histories: Schema.Array(History).check(Schema.isBetweenLength(1, 8)) },
    ({ histories }) =>
      Effect.gen(function* () {
        const storage = yield* makeExecutorStorage({ provider: "postgresql" });
        yield* storage.migrate;
        const db = database(storage);
        const executor = yield* createExecutor({
          database: storage,
          secret: Redacted.make("0".repeat(64)),
          git: memoryRepositories(),
          markdown: markdownRefusals,
          blobs: memoryBlobStore(),
          runtime: runtimeAdapter({} as never),
        } as never);
        const { schedules } = executor;
        const stored = histories.map(({ runs, ...history }, at) => {
          const owner = OwnerId.make(`owner_${at}`);
          return {
            ...history,
            owner,
            runs: runs.map((run, index) => ({
              id: ScheduledRunId.make(`run_${String((index * 7) % 24).padStart(2, "0")}_${at}`),
              app: appIds[run.app] ?? unused(),
              owner,
              startedAt: new Date(run.minute * 60_000 + 7),
              status: run.waiting ? ("awaiting-approval" as const) : ("succeeded" as const),
            })),
          };
        });
        for (const run of stored.flatMap(({ runs }) => runs))
          yield* db.create("scheduledRuns", {
            ...run,
            scheduleId: ScheduleId.make("sch_one"),
            name: "daily",
            scheduledAt: run.startedAt,
            finishedAt: null,
            requestId: null,
            expiresAt: null,
            failure: null,
            runner: "runner",
            revision: "saved",
            answer: null,
          });

        for (const { runs, owner, limit, seen } of stored) {
          const apps = appIds.slice(0, seen);
          const visible = runs
            .filter((run) => apps.includes(run.app))
            .toSorted(
              (a, b) => b.startedAt.getTime() - a.startedAt.getTime() || (a.id < b.id ? 1 : -1),
            );
          const pageCount = Math.max(1, Math.ceil(visible.length / limit));
          let cursor: Cursor | undefined;
          for (const page of Array.from({ length: pageCount }).keys()) {
            const listed: ReadonlyArray<ListedScheduledRun> = yield* schedules.runs({
              owner,
              apps,
              limit,
              ...(cursor === undefined ? {} : { cursor }),
            });
            expect(ids(listed)).toEqual(ids(visible.slice(page * limit, (page + 1) * limit)));
            expect(listed.slice(0, -1).every((run) => run.older === undefined)).toBe(true);
            cursor = listed.at(-1)?.older;
            expect(cursor !== undefined).toBe(page < pageCount - 1);
          }
          expect(ids(yield* schedules.runs({ owner, apps, pending: true }))).toEqual(
            ids(visible.filter((run) => run.status === "awaiting-approval")),
          );
          expect(yield* schedules.runs({ owner, apps: [] })).toEqual([]);
          const promised = promiseExecutor(executor);
          expect(
            ids(yield* Effect.promise(() => promised.schedules.runs({ owner, apps, limit }))),
          ).toEqual(ids(visible.slice(0, limit)));
          expect(ids(yield* schedules.runs({ owner, apps }))).toEqual(
            ids(visible.slice(0, scheduledRunPageDefault)),
          );
        }
        for (const refused of [
          { cursor: Cursor.make("run_00") },
          { cursor: Cursor.make("yesterday~run_00") },
          { pending: true, limit: 5 },
        ])
          expect(Result.isFailure(yield* Effect.result(schedules.runs(refused)))).toBe(true);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(pgliteLayer(), SecureRandom.layerWebCrypto, Digest.layerWebCrypto),
        ),
      ),
    {
      runs: 2,
      regressions: {
        "runs that started together across a page": {
          histories: [
            {
              runs: Array.from(
                { length: 5 },
                () => ({ minute: 0, app: 0, waiting: false }) as const,
              ),
              limit: 2,
              seen: 1,
            },
          ],
        },
      },
    },
  ),
});
