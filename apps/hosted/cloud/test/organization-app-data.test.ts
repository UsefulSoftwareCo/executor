import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { erasureDatabase } from "../testing/app-erasure.ts";
import {
  afterErasure,
  allOf,
  erased,
  everything,
  otherOrganization,
  type Trouble,
} from "../testing/organization-app-data.ts";
import { giveBack, held, heldBefore, purged } from "../testing/held-host-data.ts";
import {
  answersToRemovals,
  purgedByAnOlderHost,
  setAsideByAHost,
} from "../testing/kept-app-removals.ts";
import declarations from "./organization-app-data.verifies.ts";

tests(declarations, {
  "every-app-is-erased-and-shared-data-stays": property(
    {},
    () =>
      Effect.gen(function* () {
        for (const trouble of [
          "none",
          "every-tenth-call-fails",
          "one-host-is-slow",
        ] satisfies ReadonlyArray<Trouble>) {
          const run = yield* erased({ mode: "held", status: "erasing", trouble });
          expect({ trouble, failedAt: run.failedAt, waiting: run.waiting }).toEqual({
            trouble,
            failedAt: null,
            waiting: 0,
          });
          expect(run.now).toEqual(afterErasure);
          expect(new Set(run.hosts).size).toBe(25);
          expect(run.steps.at(-1)).toBe("finish");
        }
      }).pipe(Effect.provide(erasureDatabase)),
    { runs: 1 },
  ),
  "one-app-that-cannot-be-erased-stops-no-other": property(
    {},
    () =>
      Effect.gen(function* () {
        const run = yield* erased({
          mode: "held",
          status: "erasing",
          trouble: "one-database-runs",
        });
        const { repository, files } = allOf("app_gone-003");
        expect(run.failedAt).toBe("erase-app-data");
        expect(run.afterFirst).toEqual({
          databases: ["app_gone-003", ...afterErasure.databases],
          repositories: [repository, ...afterErasure.repositories].toSorted(),
          files: [...files, ...afterErasure.files].toSorted(),
        });
        expect(run.again).toBe(true);
        expect(run.now).toEqual(afterErasure);
        const other = yield* erased({
          mode: "held",
          status: "erasing",
          trouble: "one-file-is-not-copied",
        });
        expect(other.failedAt).toBe("erase-app-data");
        expect(other.afterFirst.files).toContain("app-source/code_app_gone-003/workspace.json");
        expect(other.again).toBe(true);
        expect(other.now).toEqual(afterErasure);
      }).pipe(Effect.provide(erasureDatabase)),
    { runs: 1 },
  ),
  "an-app-whose-host-is-stuck-stays-whole": property(
    {},
    () =>
      Effect.gen(function* () {
        const run = yield* erased({
          mode: "held",
          status: "erasing",
          trouble: "one-host-is-stuck",
        });
        expect(run.failedAt).toBe("remove-app-hosts");
        expect(run.stillListed).toBe(109);
        expect(run.afterFirst.files).toEqual(expect.arrayContaining(allOf("app_gone-200").files));
        expect(run.afterFirst.databases).toEqual(everything.databases);
        expect(run.again).toBe(true);
        expect(run.now).toEqual(afterErasure);
      }).pipe(Effect.provide(erasureDatabase)),
    { runs: 1 },
  ),
  "only-in-the-chosen-organizations": property(
    {},
    () =>
      Effect.gen(function* () {
        for (const [mode, status, failedAt] of [
          ["records", "erasing", null],
          ["held", "running", null],
          ["held", "held", "cancel-billing"],
          ["all", "done", "remember-apps"],
          ["paused", "erasing", "remember-apps"],
          ["paused", "running", "remember-apps"],
        ] as const) {
          const run = yield* erased({ mode, status });
          expect({ mode, status, failedAt: run.failedAt, now: run.now }).toEqual({
            mode,
            status,
            failedAt,
            now: everything,
          });
          expect(run.hosts).toEqual([]);
        }
        expect((yield* erased({ mode: "all", status: "running" })).now).toEqual(afterErasure);
        for (const [mode, failedAt] of [
          ["records", null],
          ["all", "remember-apps"],
        ] as const) {
          const run = yield* erased({ mode, status: "erasing", stoppedBefore: true });
          expect({ mode, failedAt: run.failedAt, now: run.now }).toEqual({
            mode,
            failedAt,
            now: everything,
          });
        }
      }).pipe(Effect.provide(erasureDatabase)),
    { runs: 1 },
  ),
  "a-pause-stops-a-run-under-way": property(
    {},
    () =>
      Effect.gen(function* () {
        for (const [pausedAfter, failedAt, stillListed] of [
          ["unregister-webhooks", "clear-history", 133],
          ["remove-app-hosts", "remove-app-hosts", 113],
          ["purge-packages", "erase-app-data", 0],
        ] as const) {
          const run = yield* erased({
            mode: "held",
            status: "erasing",
            pausedAfter,
            thenMode: "held",
          });
          expect(`${pausedAfter}, ${run.failedAt}, ${run.stillListed}`).toBe(
            `${pausedAfter}, ${failedAt}, ${stillListed}`,
          );
          expect(run.afterFirst.databases).toEqual(everything.databases);
          expect(run.again).toBe(true);
          expect(run.now).toEqual(afterErasure);
        }
      }).pipe(Effect.provide(erasureDatabase)),
    { runs: 1 },
  ),
  "an-app-of-a-living-organization-stops-every-erase": property(
    {},
    () =>
      Effect.gen(function* () {
        for (const trouble of [
          "one-app-changes-owner",
          "one-app-changes-owner-and-no-stop-is-saved",
        ] as const) {
          const run = yield* erased({ mode: "all", status: "erasing", trouble });
          expect(run.failedAt).toBe("erase-app-data");
          expect(run.stopped).toBe(true);
          expect(run.again).toBe(false);
          expect(run.now.databases).toEqual(everything.databases);
        }
        const { failedAt, stopped, again, hosts, now } = yield* erased({
          mode: "all",
          status: "running",
          trouble: "the-deletion-vanishes",
        });
        expect({ failedAt, stopped, again, hosts, now }).toEqual({
          failedAt: "remove-app-hosts",
          stopped: true,
          again: false,
          hosts: [],
          now: everything,
        });
      }).pipe(Effect.provide(erasureDatabase)),
    { runs: 1 },
  ),
  "each-erase-says-who-asked-for-it": property(
    {},
    () =>
      Effect.gen(function* () {
        for (const [status, asked] of [
          ["running", "directly"],
          ["erasing", "early by its owner"],
          ["erasing", "early without an owner"],
          ["erasing", "after its wait"],
        ] as const) {
          const { lines } = yield* erased({ mode: "all", status, asked });
          expect(lines).toEqual([
            { organization: "org_gone", request: asked, apps: 133, finished: true },
          ]);
        }
        for (const trouble of ["one-database-runs", "the-last-step-fails"] as const) {
          const { lines } = yield* erased({
            mode: "all",
            status: "erasing",
            asked: "early by its owner",
            trouble,
          });
          expect({ trouble, lines }).toEqual({
            trouble,
            lines: [false, true].map((finished) => ({
              organization: "org_gone",
              request: "early by its owner",
              apps: 133,
              finished,
            })),
          });
        }
      }).pipe(Effect.provide(erasureDatabase)),
    { runs: 1 },
  ),
  "what-was-given-back-is-erased-again": property(
    {},
    () =>
      Effect.gen(function* () {
        const run = yield* erased({ mode: "held", status: "erasing" });
        const { now } = yield* run.giveBack(["app_gone-000"]);
        const refused = { erased: false, hosts: 0, now };
        expect(yield* run.eraseAgain("app_gone-000", "erasing")).toEqual(refused);
        expect(yield* run.eraseAgain("app_gone-000", "done", otherOrganization)).toEqual(refused);
        expect(yield* run.eraseAgain("app_other-000")).toEqual(refused);
        expect(yield* run.eraseAgain("app_gone-000")).toEqual({
          erased: true,
          hosts: 2,
          now: afterErasure,
        });
        yield* run.stop;
        expect(yield* run.eraseAgain("app_gone-000")).toEqual({
          erased: false,
          hosts: 0,
          now: afterErasure,
        });
      }).pipe(Effect.provide(erasureDatabase)),
    { runs: 1 },
  ),
  "half-a-list-erases-nothing": property(
    {},
    () =>
      Effect.gen(function* () {
        const run = yield* erased({
          mode: "all",
          status: "running",
          trouble: "one-app-is-not-saved",
          thenMode: "records",
        });
        expect(run.failedAt).toBe("remember-apps");
        expect(run.again).toBe(true);
        expect(run.hosts).toEqual([]);
        expect(run.now).toEqual(everything);
      }).pipe(Effect.provide(erasureDatabase)),
    { runs: 1 },
  ),
  "a-host-is-told-what-to-keep": property(
    {},
    () =>
      Effect.gen(function* () {
        const gone = "app_deleted-organization";
        const living = "app_living-organization";
        const back = "app_given-back";
        const answers = yield* answersToRemovals([
          { app: gone, mode: "held", body: { restorePoint: "point" } },
          { app: gone, mode: "held", body: { restorePoint: null } },
          { app: gone, mode: "held", body: {} },
          { app: gone, mode: "paused", body: { restorePoint: "point" } },
          { app: gone, mode: "all", stopped: true, body: { restorePoint: "point" } },
          { app: living, mode: "all", stopped: true, body: {} },
          { app: living, mode: "paused", body: { restorePoint: "point" } },
          { app: back, mode: "all", stopped: true, body: {} },
          { app: back, mode: "paused", body: {} },
          { app: back, mode: "all", body: {} },
        ]);
        const kept = (saved: boolean) => ({ ok: true, value: { keep: true, saved } });
        const removed = { ok: true, value: { keep: false } };
        expect(answers).toEqual([
          {
            status: 200,
            answer: kept(true),
            begun: 1,
            held: [`hosts/${gone}/restore-point: point`],
          },
          { status: 200, answer: kept(false), begun: 1, held: [] },
          { status: 503, answer: null, begun: 1, held: [] },
          { status: 503, answer: null, begun: 0, held: [] },
          { status: 503, answer: null, begun: 0, held: [] },
          { status: 200, answer: removed, begun: 1, held: [] },
          { status: 200, answer: removed, begun: 1, held: [] },
          { status: 503, answer: null, begun: 0, held: [] },
          { status: 503, answer: null, begun: 0, held: [] },
          { status: 200, answer: removed, begun: 1, held: [] },
        ]);
        for (const [mode, stopped, status, left] of [
          ["all", false, 200, 0],
          ["all", true, 503, 1],
          ["paused", false, 503, 1],
          ["records", true, 200, 0],
        ] as const)
          for (const app of [gone, back] as const)
            expect({
              app,
              mode,
              stopped,
              ...(yield* setAsideByAHost(mode, stopped, app)),
            }).toEqual({ app, mode, stopped, status, left });
      }).pipe(Effect.provide(erasureDatabase)),
    { runs: 1 },
  ),
  "an-older-host-deletes-nothing-that-is-kept": property(
    {},
    () =>
      Effect.gen(function* () {
        const app = "app_deleted-organization";
        const untouched = heldBefore.all.files.length;
        expect(yield* purgedByAnOlderHost("held")).toEqual({
          status: 200,
          deleted: false,
          left: false,
          others: untouched,
        });
        const waits = { status: 503, deleted: false, left: true, others: untouched + 1 };
        expect(yield* purgedByAnOlderHost("paused")).toEqual(waits);
        expect(yield* purgedByAnOlderHost("all", true)).toEqual(waits);
        expect(yield* purged({ app, kept: true, unreachable: true })).toEqual(waits);
        expect(yield* purged({ app, kept: false })).toEqual({
          ...waits,
          status: 204,
          deleted: true,
        });
      }).pipe(Effect.provide(erasureDatabase)),
    { runs: 1 },
  ),
  "erased-data-can-be-given-back": property(
    {},
    () =>
      Effect.gen(function* () {
        const run = yield* erased({ mode: "held", status: "erasing" });
        const returned = yield* run.giveBack(["app_gone-000", "app_gone-200", "app_other-000"]);
        expect(returned.answers).toEqual([
          {
            app: "app_gone-000",
            host: "No restore point of this app is kept.",
            data: "given back",
          },
          { app: "app_gone-200", host: "given back", data: "given back" },
          {
            app: "app_other-000",
            host: "nothing kept",
            data: "nothing kept",
          },
        ]);
        expect(new Set(returned.asked)).toEqual(new Set(["app_gone-000", "app_gone-200"]));
        expect(returned.held).toBe(run.held);
        const expected = ["app_gone-000", "app_gone-200"].map(allOf);
        expect(returned.now).toEqual({
          databases: ["app_gone-000", "app_gone-200", ...afterErasure.databases],
          repositories: afterErasure.repositories,
          files: [...expected.flatMap(({ files }) => files), ...afterErasure.files].toSorted(),
        });
      }).pipe(Effect.provide(erasureDatabase)),
    { runs: 1 },
  ),
  "a-hosts-files-are-set-aside-and-come-back": property(
    {},
    () =>
      Effect.gen(function* () {
        const run = yield* held;
        expect(run.turns).toBeGreaterThan(3);
        expect(run.left).toEqual(heldBefore.others);
        expect(run.longestKey).toBeLessThanOrEqual(1_024);
        expect(yield* giveBack(run)).toEqual({
          restorePoint: "point",
          stored: heldBefore.all,
          unknown: { left: false },
        });
      }),
    { runs: 1 },
  ),
});
