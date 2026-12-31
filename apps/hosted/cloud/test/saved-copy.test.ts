import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { TestClock } from "effect/testing";
import { Effect, Fiber, Schema } from "effect";
import { readBeside, sourceReaders } from "../testing/saved-copy.ts";
import declarations from "./saved-copy.verifies.ts";

const Small = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }));
const Large = Schema.Int.check(Schema.isBetween({ minimum: 1_001, maximum: 700_000 }));
const limit = 1_000;

tests(declarations, {
  "large-sources-share-room": property(
    { small: Small },
    ({ small }) =>
      Effect.gen(function* () {
        const { serve, read, loaded, listFits, start, pass, downloads } = sourceReaders();
        const large = 16 * 1024 * 1024;
        const first = yield* start(serve(read("first", large).pipe(Effect.andThen(Effect.never))));
        yield* pass(10);
        expect(loaded).toEqual(["first"]);
        expect(yield* listFits).toBe(false);
        const cancelled = yield* start(serve(read("cancelled", large)));
        const waiting = yield* start(serve(read("waiting", large)));
        yield* pass(100);
        yield* serve(read("small", small));
        expect(loaded).toEqual(["first", "small"]);
        yield* Fiber.interrupt(cancelled);
        yield* pass(400);
        const failure = yield* Fiber.join(waiting).pipe(Effect.flip);
        expect(failure.reason).toBe("busy");
        expect(failure.message).toContain("Wait a few seconds");
        expect(loaded).toEqual(["first", "small"]);
        const next = yield* start(
          serve(read("next", large).pipe(Effect.andThen(Effect.fail("failed")))).pipe(Effect.flip),
        );
        yield* pass(10);
        yield* Fiber.interrupt(first);
        yield* pass(10);
        expect(yield* Fiber.join(next)).toBe("failed");
        expect(yield* listFits).toBe(true);
        yield* serve(read("again", large).pipe(Effect.andThen(read("revision", large))));
        expect(loaded).toEqual(["first", "small", "next", "again", "revision"]);
        expect(yield* listFits).toBe(true);
        const held = yield* start(serve(read("holding", large).pipe(Effect.andThen(Effect.never))));
        yield* pass(10);
        const together = yield* start(
          serve(
            Effect.all([read("left", large), read("right", large)], { concurrency: "unbounded" }),
          ),
        );
        yield* pass(50);
        expect(loaded.at(-1)).toBe("holding");
        yield* Fiber.interrupt(held);
        yield* pass(500);
        expect(yield* Fiber.join(together)).toHaveLength(2);
        expect(yield* listFits).toBe(true);
        const holder = yield* start(serve(read("other", large).pipe(Effect.andThen(Effect.never))));
        yield* pass(10);
        const retried = yield* start(
          serve(
            Effect.gen(function* () {
              const refused = yield* read("busy", large).pipe(Effect.flip);
              yield* Fiber.interrupt(holder);
              yield* read("retried", large);
              return refused.reason;
            }),
          ),
        );
        yield* pass(510);
        expect(yield* Fiber.join(retried)).toBe("busy");
        expect(loaded.slice(-2)).toEqual(["other", "retried"]);
        expect(yield* listFits).toBe(true);
        const text = "x".repeat(32767) + "🍊" + '"\\\n'.repeat(65000);
        const { download, queued } = yield* downloads(text);
        const slow = yield* download;
        expect((yield* slow.pull).done).toBe(false);
        const following = yield* start(download);
        yield* queued;
        yield* pass(100);
        expect(loaded.at(-1)).toBe("download-1");
        expect(yield* listFits).toBe(false);
        yield* slow.cancel;
        yield* pass(10);
        const last = yield* Fiber.join(following);
        expect(loaded.at(-1)).toBe("download-2");
        expect(yield* listFits).toBe(false);
        const received = yield* last.finish;
        expect(received.largest).toBeLessThan(256 * 1024);
        expect(received.files).toEqual([{ path: "index.ts", content: text }]);
        expect(yield* listFits).toBe(true);
      }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
    { runs: 3 },
  ),

  "a-copy-past-the-limit-is-never-loaded": property(
    { small: Small, large: Large },
    ({ small, large }) =>
      Effect.gen(function* () {
        const repository = { characters: small, commit: "a" };
        const grown = { characters: large, commit: "b" };
        const oversized = yield* readBeside({ copy: grown, repository, limit });
        expect(oversized).toMatchObject({ commit: "a", largestLoaded: 0 });
        const swapped = yield* readBeside({
          copy: { characters: small, commit: "a" },
          savedMeanwhile: grown,
          repository,
          limit,
        });
        expect(swapped.commit).toBe("a");
        expect(swapped.largestLoaded).toBeLessThanOrEqual(limit);
      }),
  ),
  "an-outdated-copy-is-forgotten": property({ small: Small }, ({ small }) =>
    Effect.gen(function* () {
      const repository = { characters: small, commit: "a" };
      const current = { characters: small, commit: "a" };
      expect(yield* readBeside({ copy: current, repository, limit })).toMatchObject({
        commit: "a",
        forgotten: false,
      });
      const behind = { characters: small, commit: "b" };
      expect(yield* readBeside({ copy: behind, repository, limit })).toMatchObject({
        forgotten: true,
      });
    }),
  ),
});
