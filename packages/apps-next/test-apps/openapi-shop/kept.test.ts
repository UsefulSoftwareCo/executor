import { expect, it } from "@effect/vitest";
import { Duration, Effect } from "effect";
import { KeyValueStore } from "effect/persistence";
import { TestClock } from "effect/testing";
import * as CatalogStore from "../../src/internal/catalog-store.ts";

const stored: CatalogStore.Pointer = { revision: "r1", storedAt: 0, pieces: {} };
const refreshed: CatalogStore.Pointer = { revision: "r2", storedAt: 0, pieces: {} };

const kept = (
  refresh: Effect.Effect<CatalogStore.Pointer, string>,
  waits: boolean,
  final?: (error: string) => boolean,
) =>
  CatalogStore.kept(stored, {
    freshFor: Duration.minutes(5),
    staleFor: Duration.days(1),
    waits,
    refresh: () => refresh,
    failed: (error) => `failed: ${error}`,
    final,
  }).pipe(
    Effect.flip,
    Effect.orElseSucceed(() => "kept"),
  );

it.effect(
  "kept: fresh is used, stale refreshes, a failed refresh keeps the copy unless the failure is final",
  () =>
    Effect.gen(function* () {
      let refreshes = 0;
      const refresh = Effect.suspend(() => {
        refreshes++;
        return Effect.succeed(refreshed);
      });
      const fresh = yield* CatalogStore.kept(stored, {
        freshFor: Duration.minutes(5),
        staleFor: Duration.days(1),
        waits: true,
        refresh: () => refresh,
        failed: String,
      });
      expect(fresh.revision).toBe("r1");
      expect(refreshes).toBe(0);
      yield* TestClock.adjust("6 minutes");
      const call = yield* CatalogStore.kept(stored, {
        freshFor: Duration.minutes(5),
        staleFor: Duration.days(1),
        waits: false,
        refresh: () => refresh,
        failed: String,
      });
      expect(call.revision, "a call never refreshes").toBe("r1");
      const listing = yield* CatalogStore.kept(stored, {
        freshFor: Duration.minutes(5),
        staleFor: Duration.days(1),
        waits: true,
        refresh: () => refresh,
        failed: String,
      });
      expect(listing.revision).toBe("r2");
      expect(yield* kept(Effect.fail("down"), true)).toBe("kept");
      expect(yield* kept(Effect.fail("NotLinked"), true, (error) => error === "NotLinked")).toBe(
        "NotLinked",
      );
      expect(yield* kept(Effect.fail("down"), true, (error) => error === "NotLinked")).toBe("kept");
      yield* TestClock.adjust("2 days");
      expect(yield* kept(Effect.fail("down"), true)).toBe("down");
    }),
);

it.effect(
  "kept in the background: a stale listing answers the stored copy at once and refreshes apart from it; a failed refresh is noted on the pointer and not tried again until it is due, and a refresh that succeeds clears the note",
  () =>
    Effect.gen(function* () {
      const store = yield* CatalogStore.make("apps/test/kept");
      const first = yield* store.publish("r1", { page: [["a"]] });
      const outcome = { fails: true, refreshes: 0 };
      const keptInBackground = Effect.suspend(() =>
        Effect.flatMap(store.pointer, (stored) =>
          CatalogStore.kept(stored, {
            freshFor: Duration.minutes(5),
            staleFor: Duration.days(1),
            waits: true,
            background: true,
            refresh: (held) =>
              Effect.suspend(() => {
                outcome.refreshes++;
                return outcome.fails || held === undefined
                  ? Effect.fail("down")
                  : store.touch(held).pipe(Effect.mapError(String));
              }),
            failed: (error) => `failed: ${error}`,
            noteFailure: (held, failure) => store.failed(held, failure),
          }),
        ),
      );
      yield* TestClock.adjust("6 minutes");
      expect((yield* keptInBackground).revision, "the stale copy answers at once").toBe("r1");
      yield* CatalogStore.backgroundSettled;
      expect(outcome.refreshes).toBe(1);
      const noted = yield* store.pointer;
      expect(noted?.storedAt, "a failure does not make the copy fresher").toBe(first.storedAt);
      expect(noted?.failures).toBe(1);
      expect(noted?.retryAt).toBe(
        Duration.toMillis(Duration.minutes(6)) + Duration.toMillis(CatalogStore.retryAfter(1)),
      );
      yield* keptInBackground;
      yield* CatalogStore.backgroundSettled;
      expect(outcome.refreshes, "not tried again before it is due").toBe(1);
      yield* TestClock.adjust(CatalogStore.retryAfter(1));
      yield* keptInBackground;
      yield* CatalogStore.backgroundSettled;
      expect(outcome.refreshes).toBe(2);
      expect((yield* store.pointer)?.failures, "failures in a row add up").toBe(2);
      yield* TestClock.adjust(CatalogStore.retryAfter(2));
      outcome.fails = false;
      yield* keptInBackground;
      yield* CatalogStore.backgroundSettled;
      expect(outcome.refreshes).toBe(3);
      const cleared = yield* store.pointer;
      expect(cleared?.failures, "a refresh that succeeds clears the note").toBeUndefined();
      expect(cleared?.retryAt).toBeUndefined();
      expect(cleared?.storedAt).toBeGreaterThan(first.storedAt);
    }).pipe(Effect.provide(KeyValueStore.layerMemory)),
);

it.effect(
  "kept in the background: a refresh is noted before it runs, so one that never says how it ended holds the next back as long as a failed one, and longer each time",
  () =>
    Effect.gen(function* () {
      const store = yield* CatalogStore.make("apps/test/begun");
      const first = yield* store.publish("r1", { page: [["a"]] });
      const running = CatalogStore.makeBackgroundRefreshes();
      const outcome = { ends: false, refreshes: 0 };
      const listing = Effect.suspend(() =>
        Effect.flatMap(store.pointer, (stored) =>
          CatalogStore.kept(stored, {
            freshFor: Duration.minutes(5),
            staleFor: Duration.days(1),
            waits: true,
            background: true,
            refresh: (held) =>
              Effect.suspend(() => {
                outcome.refreshes++;
                return outcome.ends && held !== undefined ? store.touch(held) : Effect.never;
              }),
            failed: String,
            noteFailure: (held, failure) => store.failed(held, failure),
            begin: (held, failure) => store.begin(held, failure),
          }),
        ),
      ).pipe(
        Effect.provideService(CatalogStore.CurrentBackgroundRefreshes, running),
        Effect.tap(() => Effect.forEach(Array.from({ length: 20 }), () => Effect.yieldNow)),
      );
      yield* TestClock.adjust("6 minutes");
      expect((yield* listing).revision, "the stale copy answers at once").toBe("r1");
      expect(outcome.refreshes).toBe(1);
      expect((yield* store.pointer)?.storedAt, "the copy gets no fresher").toBe(first.storedAt);
      yield* listing;
      expect(outcome.refreshes, "not beside one that runs").toBe(1);
      yield* CatalogStore.stopRefreshes(running);
      expect(running.count).toBe(0);
      yield* listing;
      expect(outcome.refreshes, "not at once after one that was stopped").toBe(1);
      yield* TestClock.adjust(CatalogStore.retryAfter(1));
      yield* listing;
      expect(outcome.refreshes).toBe(2);
      yield* CatalogStore.stopRefreshes(running);
      yield* TestClock.adjust(CatalogStore.retryAfter(1));
      yield* listing;
      expect(outcome.refreshes, "the second wait is longer").toBe(2);
      yield* TestClock.adjust(CatalogStore.retryAfter(1));
      outcome.ends = true;
      yield* listing;
      yield* CatalogStore.settledRefreshes(running);
      expect(outcome.refreshes).toBe(3);
      const cleared = yield* store.pointer;
      expect(cleared?.storedAt).toBeGreaterThan(first.storedAt);
      expect(cleared, "a refresh that succeeds clears the note").not.toHaveProperty("retryAt");
      expect(cleared).not.toHaveProperty("failures");
    }).pipe(Effect.provide(KeyValueStore.layerMemory)),
);

it.effect(
  "kept in the background: a refresh is stopped before its note runs out, however late its listing answers",
  () =>
    Effect.gen(function* () {
      const store = yield* CatalogStore.make("apps/test/longest");
      const stored = yield* store.publish("r1", { page: [["a"]] });
      yield* TestClock.adjust("6 minutes");
      const running = CatalogStore.makeBackgroundRefreshes();
      let stopped = 0;
      yield* CatalogStore.kept(stored, {
        freshFor: Duration.minutes(5),
        staleFor: Duration.days(1),
        waits: true,
        background: true,
        refresh: () => Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(() => stopped++))),
        failed: String,
        begin: (held, failure) => store.begin(held, failure),
      }).pipe(Effect.provideService(CatalogStore.CurrentBackgroundRefreshes, running));
      yield* Effect.forEach(Array.from({ length: 20 }), () => Effect.yieldNow);
      expect(running.count).toBe(1);
      yield* TestClock.adjust(CatalogStore.longestRefresh);
      yield* CatalogStore.settledRefreshes(running);
      expect(stopped).toBe(1);
      expect(running.fibers.size, "nothing is kept of a refresh that ended").toBe(0);
      const now = Duration.toMillis(Duration.sum(Duration.minutes(6), CatalogStore.longestRefresh));
      expect((yield* store.pointer)?.retryAt).toBeGreaterThan(now);
    }).pipe(Effect.provide(KeyValueStore.layerMemory)),
);

it("the wait after failed refreshes doubles from 30 seconds and stops at an hour", () => {
  expect(
    [1, 2, 3, 4, 7, 8, 40].map((failures) => Duration.toSeconds(CatalogStore.retryAfter(failures))),
  ).toEqual([30, 60, 120, 240, 1920, 3600, 3600]);
});
