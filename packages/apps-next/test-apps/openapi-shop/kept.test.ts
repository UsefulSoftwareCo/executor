import { expect, it } from "@effect/vitest";
import { Duration, Effect } from "effect";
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
