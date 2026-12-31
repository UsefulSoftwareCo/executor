import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Fiber, Schema } from "effect";
import { TestClock } from "effect/testing";
import { keptAfterRead } from "../testing/listing-memory.ts";
import {
  listingServer,
  type Size,
  stepMs,
  takenAtIntervals,
  testRoom,
  writtenPages,
} from "../testing/listing-room.ts";
import { roomAcrossRequests } from "../testing/listing-room-workerd.ts";
import { packedText, savedListReads } from "../testing/packed-lists.ts";
import declarations from "./listing-room.verifies.ts";

const between = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));
const Times = {
  savedMs: between(0, 90),
  loadMs: between(200, 4_000),
  writeMs: between(1, 900),
};
const hour = 3_600_000;
const lists = [
  "app_small_one",
  "app_ordinary_one",
  "app_ordinary_two",
  "app_ordinary_three",
  "app_ordinary_four",
  "app_ordinary_five",
  "app_large_one",
  "app_large_two",
  "app_large_three",
  "app_huge_one",
];
const onTestClock = <A, E>(test: Effect.Effect<A, E, never>) =>
  test.pipe(Effect.provide(TestClock.layer()));

tests(declarations, {
  "together-within-the-room": property(
    {
      ...Times,
      reads: Schema.Array(
        Schema.Struct({ list: Schema.Literals(lists), afterMs: between(0, 400) }),
      ).check(Schema.isMinLength(4), Schema.isMaxLength(14)),
      unsaved: Schema.Array(Schema.Literals(lists)).check(Schema.isMaxLength(4)),
    },
    ({ reads, unsaved, ...times }) =>
      Effect.gen(function* () {
        const server = yield* listingServer(times);
        for (const list of lists) if (!unsaved.includes(list)) yield* server.save(list, hour);
        const started = [];
        for (const { list, afterMs } of reads) {
          yield* server.pass(afterMs);
          started.push({ list, fiber: yield* server.start(list) });
        }
        for (const { list, fiber } of started) {
          const answer = yield* server.finish(fiber);
          if (answer.error === undefined || list === "app_small_one")
            expect(answer).toMatchObject({ whole: true, own: true, error: undefined });
          else expect(answer.error._tag).toBe("ToolListingBusy");
          expect(answer.tookMs).toBeLessThanOrEqual(
            (list === "app_small_one" ? 0 : testRoom.waitMillis + times.writeMs) +
              times.savedMs +
              times.loadMs +
              200,
          );
        }
        expect(server.seen.most.ordinary).toBeLessThanOrEqual(testRoom.ordinary.bytes);
        expect(server.seen.most.large).toBeLessThanOrEqual(testRoom.largeBytes);
      }).pipe(Effect.scoped, onTestClock),
    { runs: 60 },
  ),
  "waits-end-clearly": property(
    {
      savedMs: between(0, 90),
      writeMs: between(1, 900),
      saved: Schema.Boolean,
      list: Schema.Literals(["app_ordinary_one", "app_large_one", "app_huge_one"]),
    },
    ({ saved, list, ...times }) =>
      Effect.gen(function* () {
        const server = yield* listingServer({ ...times, loadMs: 1_000 });
        if (saved) yield* server.save(list, hour);
        const others = yield* server.fill();
        expect(others.both).toBe(true);
        const waiting = yield* server.finish(yield* server.start(list));
        expect(waiting.error).toEqual(
          expect.objectContaining({ _tag: "ToolListingBusy", waitedMs: testRoom.waitMillis }),
        );
        expect(server.seen.loads).toEqual(saved ? [] : [list]);
        expect(yield* server.cache.get(list)).toBeUndefined();
        yield* others.empty;
        const again = yield* server.finish(yield* server.start(list));
        expect(again).toMatchObject({ whole: true, error: undefined });
        yield* server.pass(10_000);
        expect(yield* server.isEmpty).toBe(true);
      }).pipe(Effect.scoped, onTestClock),
    { runs: 20 },
  ),
  "room-comes-back": property(
    {
      ...Times,
      saved: Schema.Boolean,
      end: Schema.Literals(["finished", "cancelled", "failed", "refused"]),
      afterMs: between(1, 5_000),
      size: Schema.Literals(["ordinary", "large", "huge"] satisfies Array<Size>),
    },
    ({ saved, end, afterMs, size, ...times }) =>
      Effect.gen(function* () {
        const server = yield* listingServer(times);
        const first = `app_${size}_${end === "refused" ? "refused" : "one"}`;
        const next = `app_${size}_two`;
        yield* server.save(next, 0);
        if (saved || end === "refused") yield* server.save(first, 0);
        if (end === "refused") {
          const answer = yield* server.finish(yield* server.startAfterRefusal(first, next));
          expect(answer.own).toBe(true);
          expect(answer.tookMs).toBeLessThanOrEqual(2 * times.savedMs + 4 * stepMs);
        } else {
          const reading = yield* server.start(
            first,
            end === "failed" ? { writes: Effect.die("not written") } : {},
          );
          if (end === "cancelled") {
            yield* server.pass(afterMs);
            yield* Fiber.interrupt(reading);
            if (!saved) yield* server.pass(times.loadMs + times.writeMs + 4 * stepMs);
          } else yield* server.finish(reading);
          if (!saved) yield* server.pass(times.writeMs + 4 * stepMs);
          expect(yield* server.isEmpty).toBe(true);
          const answer = yield* server.finish(yield* server.start(next));
          expect(answer).toMatchObject({ whole: true, own: true, error: undefined });
          expect(answer.tookMs).toBeLessThanOrEqual(times.savedMs + times.writeMs + 4 * stepMs);
        }
        yield* server.pass(1_000);
        expect(yield* server.isEmpty).toBe(true);
      }).pipe(Effect.scoped, onTestClock),
    { runs: 60 },
  ),
  "refused-work-keeps-nothing": property(
    {
      ...Times,
      savedMs: between(0, 1_000),
      saved: Schema.Boolean,
      end: Schema.Literals(["finished", "cancelled"]),
      afterMs: between(1, 5_000),
      refusesAfterMs: between(0, 200),
      size: Schema.Literals(["ordinary", "large", "huge"] satisfies Array<Size>),
    },
    ({ saved, end, afterMs, refusesAfterMs, size, ...times }) =>
      Effect.gen(function* () {
        const server = yield* listingServer(times, testRoom, refusesAfterMs);
        const list = `app_${size}_one`;
        if (saved) yield* server.save(list, 0);
        const reading = yield* server.start(list);
        if (end === "cancelled") {
          yield* server.pass(afterMs);
          yield* server.cancel(reading);
        } else {
          const answer = yield* server.finish(reading);
          expect(answer).toMatchObject({ whole: true, own: true });
          expect(answer.tookMs).toBeLessThanOrEqual(
            times.savedMs + refusesAfterMs + times.loadMs + 2 * times.writeMs + 200,
          );
          if (!saved) expect(server.seen.loads).toEqual([list]);
        }
        expect(yield* server.isEmpty).toBe(true);
        const next = yield* server.finish(yield* server.start(list));
        expect(next).toMatchObject({ whole: true, own: true });
      }).pipe(Effect.scoped, onTestClock),
    {
      runs: 30,
      regressions: {
        "its saved copy comes late": {
          savedMs: 1_000,
          saved: true,
          loadMs: 2_000,
          writeMs: 1,
          end: "finished",
          afterMs: 1,
          refusesAfterMs: 50,
          size: "large",
        },
        "cancelled before the host refused": {
          savedMs: 0,
          saved: false,
          loadMs: 200,
          writeMs: 1,
          end: "cancelled",
          afterMs: 50,
          refusesAfterMs: 200,
          size: "large",
        },
      },
    },
  ),
  "an-untaken-page-lets-go": property(
    { takes: between(0, 6), everyMs: between(100, 4_900) },
    ({ takes, everyMs }) =>
      Effect.gen(function* () {
        const server = yield* listingServer({ savedMs: 0, loadMs: 1_000, writeMs: 10 });
        yield* server.save("app_ordinary_one", 0);
        yield* server.start("app_ordinary_one", { sends: takenAtIntervals(takes, everyMs) });
        yield* server.pass(takes * everyMs + 2 * stepMs);
        yield* server.pass(testRoom.goneMillis - 200);
        expect(yield* server.isEmpty).toBe(false);
        yield* server.pass(400);
        expect(yield* server.isEmpty).toBe(true);
      }).pipe(Effect.scoped, onTestClock),
    { runs: 20 },
  ),
  "one-evaluation-for-one-list": property(
    { ...Times, loadMs: between(1_000, 40_000), share: between(1, 95) },
    ({ share, ...times }) =>
      Effect.gen(function* () {
        const server = yield* listingServer(times);
        const first = yield* server.start("app_large_one");
        const afterMs = times.savedMs + 4 * stepMs + Math.floor((times.loadMs * share) / 100);
        yield* server.pass(afterMs);
        const second = yield* server.start("app_large_one");
        expect(yield* server.finish(first)).toMatchObject({ whole: true, error: undefined });
        const answer = yield* server.finish(second);
        expect(answer).toMatchObject({ whole: true, error: undefined });
        expect(answer.tookMs).toBeLessThanOrEqual(
          Math.max(0, times.loadMs - afterMs) + 2 * (times.savedMs + times.writeMs) + 12 * stepMs,
        );
        expect(server.seen.loads).toEqual(["app_large_one"]);
      }).pipe(Effect.scoped, onTestClock),
    {
      runs: 25,
      regressions: {
        "longer than a wait": { savedMs: 0, loadMs: 40_000, writeMs: 1, share: 1 },
      },
    },
  ),
  "refreshes-give-way": property(
    { ...Times, writeMs: between(300, 900), stale: between(5, 9) },
    ({ stale, ...times }) =>
      Effect.gen(function* () {
        const server = yield* listingServer(times);
        const names = Array.from({ length: stale }, (_, index) => `app_large_stale${index}`);
        yield* Effect.forEach([...names, "app_large_one"], (list) => server.save(list, hour));
        for (const list of names)
          expect(yield* server.finish(yield* server.start(list))).toMatchObject({ whole: true });
        const others = yield* server.fillInTurn;
        expect(others.both).toBe(true);
        yield* server.pass(times.loadMs + 4 * stepMs);
        expect(server.seen.mostLoading).toBeLessThanOrEqual(testRoom.refreshes);
        const reader = yield* server.start("app_large_one");
        yield* server.pass(times.savedMs + 4 * stepMs);
        yield* others.empty;
        const answer = yield* server.finish(reader);
        expect(answer).toMatchObject({ whole: true, error: undefined });
        expect(answer.tookMs).toBeLessThanOrEqual(2 * times.savedMs + times.writeMs + 8 * stepMs);
        yield* server.readUntilRefreshed([...names, "app_large_one"], 3);
        expect(new Set(server.seen.finished)).toEqual(new Set([...names, "app_large_one"]));
      }).pipe(Effect.scoped, onTestClock),
    { runs: 25 },
  ),
  "a-waiting-refresh-keeps-nothing": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* keptAfterRead).toEqual({ read: 80, refreshing: true, kept: false });
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "calls-do-not-wait": property({ savedMs: between(0, 90) }, ({ savedMs }) =>
    Effect.gen(function* () {
      const server = yield* listingServer({ savedMs, loadMs: 1_000, writeMs: 10 });
      yield* server.save("app_large_one", 0);
      expect((yield* server.fill()).both).toBe(true);
      const call = yield* server.start("app_large_one", { roomWaitMillis: 1_000 });
      const answer = yield* server.finish(call);
      expect(answer.error).toEqual(
        expect.objectContaining({ _tag: "ToolListingBusy", waitedMs: 1_000 }),
      );
      expect(answer.tookMs).toBeLessThanOrEqual(1_000 + savedMs + stepMs);
    }).pipe(Effect.scoped, onTestClock),
  ),
  "kept-lists-do-not-wait": property(
    { ...Times, size: Schema.Literals(["ordinary", "large", "huge"] satisfies Array<Size>) },
    ({ size, ...times }) =>
      Effect.gen(function* () {
        const server = yield* listingServer(times, { ...testRoom, counts: "preparing" });
        const kept = `app_${size}_one`;
        const unprepared = `app_${size}_two`;
        yield* server.save(kept, 0);
        const others = yield* server.fill();
        expect(others.both).toBe(true);
        const served = yield* server.finish(yield* server.start(kept));
        expect(served).toMatchObject({ whole: true, own: true, error: undefined });
        expect(served.tookMs).toBeLessThanOrEqual(times.savedMs + times.writeMs + 4 * stepMs);
        const waiting = yield* server.finish(yield* server.start(unprepared));
        expect(waiting.error).toEqual(
          expect.objectContaining({ _tag: "ToolListingBusy", waitedMs: testRoom.waitMillis }),
        );
        yield* others.empty;
        const prepared = yield* server.finish(yield* server.start(unprepared));
        expect(prepared).toMatchObject({ whole: true, own: true, error: undefined });
        yield* server.pass(times.writeMs + 10_000);
        expect(yield* server.isEmpty).toBe(true);
      }).pipe(Effect.scoped, onTestClock),
    { runs: 25 },
  ),
  "lookups-count-too": property({ loadMs: between(200, 4_000) }, ({ loadMs }) =>
    Effect.gen(function* () {
      const server = yield* listingServer({ savedMs: 0, loadMs, writeMs: 500 });
      const free = yield* server.finish(yield* server.startLookup("app_large_one", "whole"));
      expect(free.error).toBeUndefined();
      expect(yield* server.isEmpty).toBe(true);
      const others = yield* server.fill();
      const tool = yield* server.startLookup("app_large_one", "whole");
      const schedules = [
        yield* server.startLookup("app_large_two", "patient"),
        yield* server.startLookup("app_large_three", "patient"),
      ] as const;
      expect((yield* server.finish(tool)).error).toBe("ToolListingBusy");
      yield* server.pass(2 * testRoom.waitMillis);
      expect(schedules.map((lookup) => lookup.pollUnsafe())).toEqual([undefined, undefined]);
      yield* others.empty;
      expect(yield* server.isEmpty).toBe(false);
      const first = yield* server.finish(schedules[0]);
      const second = yield* server.finish(schedules[1]);
      expect([first.error, second.error]).toEqual([undefined, undefined]);
      expect(second.tookMs).toBeGreaterThanOrEqual(first.tookMs + 500);
      expect(yield* server.isEmpty).toBe(true);
    }).pipe(Effect.scoped, onTestClock),
  ),
  "size-comes-first": property(
    {
      text: Schema.String,
      repeat: between(1, 3_000),
      room: Schema.Literals(["now", "later", "unwanted"]),
    },
    (input) =>
      Effect.gen(function* () {
        const seen = yield* savedListReads(input);
        expect(seen).toEqual({
          asked: input.room === "later" ? [seen.expected, seen.expected] : [seen.expected],
          expected: seen.expected,
          reads: input.room === "later" ? 2 : 1,
          keptWhileWaiting: false,
          same: input.room !== "unwanted",
        });
      }),
    { runs: 12 },
  ),
  "packed-text-is-the-same": property(
    { text: Schema.String, before: between(0, 3), repeat: between(1, 4) },
    (input) =>
      Effect.gen(function* () {
        const { same, bytes, expectedBytes } = yield* packedText(input);
        expect(same).toBe(true);
        expect(bytes).toBe(expectedBytes);
      }),
    {
      runs: 25,
      regressions: { "a pair across a slice": { text: "\ud83d\ude00", before: 1, repeat: 4 } },
    },
  ),
  "across-requests": property(
    {},
    () =>
      Effect.gen(function* () {
        const { steps, afterLeaving, answers, nextWaitedMs } =
          yield* Effect.promise(roomAcrossRequests);
        expect(steps).toEqual([
          "first began",
          "first ended",
          "second began",
          "second ended",
          "first answered",
          "second answered",
        ]);
        expect(afterLeaving).toEqual([
          "leaving began",
          "next began",
          "next ended",
          "next answered",
        ]);
        expect(answers).toEqual(["done", "done", "done", "done"]);
        expect(nextWaitedMs).toBeLessThanOrEqual(3_500);
      }),
    { runs: 1 },
  ),
  "pages-are-whole": property(
    {
      tools: between(0, 400),
      descriptions: between(1, 200),
      limit: between(1, 400),
      chars: between(1_000, 3_000_000),
    },
    (input) =>
      Effect.gen(function* () {
        const written = yield* writtenPages(input);
        expect(written.same).toBe(true);
        expect(written.names).toEqual(written.expected);
      }),
    {
      runs: 25,
      regressions: {
        "several pieces": { tools: 400, descriptions: 200, limit: 400, chars: 3_000_000 },
      },
    },
  ),
});
