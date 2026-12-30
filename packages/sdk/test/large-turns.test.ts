import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import { largeLists, stepMs, writtenPages } from "../testing/large-turns.ts";
import { turnsAcrossRequests } from "../testing/large-turns-workerd.ts";
import declarations from "./large-turns.verifies.ts";

const between = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));
const Times = {
  savedMs: between(0, 600),
  loadMs: between(200, 12_000),
  writeMs: between(1, 900),
};
const hour = 3_600_000;
const waitMs = 20_000;

tests(declarations, {
  "one-at-a-time": property(
    {
      ...Times,
      loadMs: between(200, 4_000),
      reads: Schema.Array(
        Schema.Struct({
          list: Schema.Literals(["app_large_one", "app_large_two", "app_large_three", "app_small"]),
          afterMs: between(0, 1_500),
        }),
      ).check(Schema.isMinLength(2), Schema.isMaxLength(7)),
      unsaved: Schema.Literals(["none", "app_large_two"]),
    },
    ({ reads, unsaved, ...times }) =>
      Effect.gen(function* () {
        const app = yield* largeLists(times);
        for (const list of ["app_large_one", "app_large_two", "app_large_three"]) {
          app.know(list);
          if (list !== unsaved) yield* app.save(list, hour);
        }
        const started = [];
        for (const { list, afterMs } of reads) {
          yield* app.pass(afterMs);
          started.push({ list, fiber: yield* app.start(list) });
        }
        for (const { list, fiber } of started) {
          const answer = yield* app.finish(fiber);
          if (list === "app_small") {
            expect(answer).toMatchObject({ tools: 1, own: true, error: undefined });
            expect(answer.tookMs).toBeLessThanOrEqual(times.savedMs + times.loadMs + 4 * stepMs);
          } else if (answer.error === undefined)
            expect(answer).toMatchObject({ tools: 60, own: true });
          else expect(answer.error._tag).toBe("ToolListingBusy");
          expect(answer.tookMs).toBeLessThanOrEqual(
            waitMs + times.loadMs + times.writeMs * 3 + 600,
          );
        }
        expect(app.seen.together).toBeLessThanOrEqual(1);
      }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
    { runs: 60 },
  ),
  "waits-end-clearly": property(
    { savedMs: between(0, 600), writeMs: between(1, 900), saved: Schema.Boolean },
    ({ saved, ...times }) =>
      Effect.gen(function* () {
        const app = yield* largeLists({ ...times, loadMs: 1_000 });
        app.know("app_large_one");
        if (saved) yield* app.save("app_large_one", hour);
        expect(yield* app.occupy(60_000)).toBe(true);
        const waiting = yield* app.start("app_large_one");
        expect(yield* app.finish(waiting)).toMatchObject({
          error: { _tag: "ToolListingBusy", waitedMs: waitMs },
        });
        expect(app.seen.loads).toEqual([]);
        expect(yield* app.cache.get("app_large_one")).toBeUndefined();
        yield* app.pass(60_000);
        const again = yield* app.start("app_large_one");
        expect(yield* app.finish(again)).toMatchObject({ tools: 60, error: undefined });
      }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
    { runs: 20 },
  ),
  "a-lost-turn-ends": property(
    { savedMs: between(0, 600), heldMs: between(1, 19_999) },
    ({ savedMs, heldMs }) =>
      Effect.gen(function* () {
        const app = yield* largeLists({ savedMs, loadMs: 1_000, writeMs: 10 });
        app.know("app_large_one");
        yield* app.save("app_large_one", 0);
        expect(yield* app.occupy(20_000)).toBe(true);
        yield* app.pass(heldMs);
        const answer = yield* app.finish(yield* app.start("app_large_one"));
        expect(answer).toMatchObject({ tools: 60, error: undefined });
        expect(answer.tookMs).toBeGreaterThanOrEqual(20_000 - heldMs + savedMs + 10);
        expect(answer.tookMs).toBeLessThanOrEqual(20_000 - heldMs + savedMs + 10 + 3 * stepMs);
      }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
    { runs: 20 },
  ),
  "whole-evaluations-take-turns": property(
    { ...Times, loadMs: between(200, 4_000), afterMs: between(0, 2_000) },
    ({ afterMs, ...times }) =>
      Effect.gen(function* () {
        const app = yield* largeLists(times);
        for (const list of ["app_large_one", "app_large_two"]) {
          app.know(list);
          yield* app.save(list, hour);
        }
        app.knowSmall("app_large_three");
        yield* app.finish(yield* app.startWhole("app_large_three"));
        const reading = yield* app.start("app_large_one");
        yield* app.pass(afterMs);
        const whole = [
          yield* app.startWhole("app_large_two"),
          yield* app.startWhole("app_large_three"),
        ];
        expect(yield* app.finish(reading)).toMatchObject({ tools: 60, error: undefined });
        for (const fiber of whole) yield* app.finish(fiber);
        yield* app.pass(30_000);
        expect(app.seen.together).toBe(1);
      }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
    { runs: 25 },
  ),
  "one-evaluation-for-one-list": property(
    { ...Times, loadMs: between(1_000, 26_000), share: between(1, 95) },
    ({ share, ...times }) =>
      Effect.gen(function* () {
        const app = yield* largeLists(times);
        app.know("app_large_one");
        const first = yield* app.start("app_large_one");
        const afterMs = times.savedMs + 4 * stepMs + Math.floor((times.loadMs * share) / 100);
        yield* app.pass(afterMs);
        const second = yield* app.start("app_large_one");
        expect(yield* app.finish(first)).toMatchObject({ tools: 60, error: undefined });
        const answer = yield* app.finish(second);
        expect(answer).toMatchObject({ tools: 60, error: undefined });
        expect(answer.tookMs).toBeLessThanOrEqual(
          Math.max(0, times.loadMs - afterMs) + 2 * (times.savedMs + times.writeMs) + 12 * stepMs,
        );
        expect(app.seen.loads).toEqual(["app_large_one"]);
      }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
    {
      runs: 25,
      regressions: {
        "longer than a wait": { savedMs: 0, loadMs: 26_000, writeMs: 1, share: 1 },
      },
    },
  ),
  "a-failed-read-ends-its-turn": property({ savedMs: between(0, 600) }, ({ savedMs }) =>
    Effect.gen(function* () {
      const app = yield* largeLists({ savedMs, loadMs: 1_000, writeMs: 10 });
      for (const list of ["app_large_refused", "app_large_two"]) {
        app.know(list);
        yield* app.save(list, 0);
      }
      const reading = yield* app.startAfterRefusal("app_large_refused", "app_large_two");
      const answer = yield* app.finish(reading);
      expect(answer.own).toBe(true);
      expect(answer.tookMs).toBeLessThanOrEqual(2 * savedMs + 4 * stepMs);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  ),
  "refreshes-give-way": property(
    { ...Times, loadMs: between(2_100, 12_000), intoMs: between(1, 1_900) },
    ({ intoMs, ...times }) =>
      Effect.gen(function* () {
        const app = yield* largeLists(times);
        yield* Effect.forEach(["app_large_one", "app_large_two"], (list) => app.save(list, hour));
        app.know("app_large_one");
        app.know("app_large_two");
        const first = yield* app.start("app_large_one");
        yield* app.pass(times.savedMs + times.writeMs + intoMs + 3 * stepMs);
        expect(app.seen.loads).toEqual(["app_large_one"]);
        const second = yield* app.start("app_large_two");
        const answer = yield* app.finish(second);
        expect(answer.tools).toBe(60);
        expect(answer.tookMs).toBeLessThanOrEqual(times.savedMs + times.writeMs + 4 * stepMs);
        expect(yield* app.finish(first)).toMatchObject({ tools: 60, error: undefined });
        yield* app.pass(60_000);
        expect(new Set(app.seen.finished)).toEqual(new Set(["app_large_one", "app_large_two"]));
        expect(app.seen.together).toBe(1);
      }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
    { runs: 25 },
  ),
  "first-seen": property(
    { savedMs: between(101, 900), loadMs: between(3_000, 4_000), writeMs: between(1, 900) },
    (times) =>
      Effect.gen(function* () {
        const app = yield* largeLists(times);
        const lists = ["app_large_one", "app_large_two", "app_large_three"];
        yield* Effect.forEach(lists, (list) => app.save(list, hour));
        const readers = yield* Effect.forEach(lists, (list) => app.start(list));
        for (const [index, reader] of readers.entries()) {
          const answer = yield* app.finish(reader);
          expect(answer).toMatchObject({ tools: 60, error: undefined });
          expect(answer.tookMs).toBeLessThanOrEqual(
            (index + 1) * (times.savedMs + times.writeMs + 4 * stepMs),
          );
        }
        expect(app.seen.loads).toEqual(expect.arrayContaining(lists));
        yield* app.pass(60_000);
        expect(app.seen.loads.length).toBeGreaterThanOrEqual(6);
        expect(new Set(app.seen.finished)).toEqual(new Set(lists));
      }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
    { runs: 20 },
  ),
  "calls-do-not-wait": property({ savedMs: between(0, 600) }, ({ savedMs }) =>
    Effect.gen(function* () {
      const app = yield* largeLists({ savedMs, loadMs: 1_000, writeMs: 10 });
      app.know("app_large_one");
      yield* app.save("app_large_one", 0);
      expect(yield* app.occupy(60_000)).toBe(true);
      const call = yield* app.start("app_large_one", { turnWaitMillis: 1_000 });
      expect(yield* app.finish(call)).toMatchObject({
        tookMs: 1_000,
        error: { _tag: "ToolListingBusy", waitedMs: 1_000 },
      });
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  ),
  "across-requests": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* Effect.promise(turnsAcrossRequests)).toEqual({
          steps: [
            "first began",
            "first ended",
            "second began",
            "second ended",
            "first answered",
            "second answered",
          ],
          afterLeaving: ["leaving began", "next began", "next ended", "next answered"],
          answers: ["done", "done", "done", "done"],
        });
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
