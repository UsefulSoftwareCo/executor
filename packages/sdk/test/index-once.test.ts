import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import { sessionsSearching } from "../testing/index-once.ts";
import declarations from "./index-once.verifies.ts";

const between = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));

tests(declarations, {
  "one-write-for-one-list": property(
    {
      sessions: between(1, 8),
      apartMs: between(0, 300),
      loadMs: between(2_500, 6_000),
      saveMs: between(0, 3_000),
      writeMs: between(1, 40_000),
      failures: Schema.Literals([0, 0, 1]),
    },
    ({ sessions, apartMs, ...times }) =>
      Effect.gen(function* () {
        const server = yield* sessionsSearching(times);
        const searches = yield* Effect.forEach(Array.from({ length: sessions }), () =>
          Effect.tap(server.search, () => server.pass(apartMs)),
        );
        const answers = yield* Effect.forEach(searches, server.finish);
        yield* server.pass(times.saveMs + times.writeMs + 200);
        expect(server.seen.built).toBe(1);
        expect(server.seen.mostWriting).toBe(1);
        expect(server.seen.writes).toBe(1 + times.failures);
        expect(server.seen.saved).toBe(1);
        const found = answers.filter((answer) => answer.found);
        expect(found.length).toBeGreaterThanOrEqual(sessions - times.failures);
        for (const answer of found) expect(answer.savedBefore).toBe(1);
      }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
    {
      runs: 60,
      regressions: {
        "a slow write": {
          sessions: 5,
          apartMs: 100,
          loadMs: 2_500,
          saveMs: 0,
          writeMs: 31_000,
          failures: 0,
        },
      },
    },
  ),
  "a-stopped-writer-is-replaced": property(
    {
      sessions: between(1, 6),
      stoppedAfterMs: between(50, 8_900),
      apartMs: between(0, 400),
      waitedMs: between(0, 4_000),
      writeMs: between(12_000, 15_000),
      nextWriteMs: between(50, 12_000),
    },
    ({ sessions, stoppedAfterMs, apartMs, waitedMs, writeMs, nextWriteMs }) =>
      Effect.gen(function* () {
        const loadMs = 2_500;
        const server = yield* sessionsSearching({
          loadMs,
          saveMs: 40_000,
          writeMs,
          nextWriteMs,
          failures: 0,
        });
        yield* server.searchThatStops;
        yield* server.pass(loadMs + 100);
        const searches = yield* Effect.forEach(Array.from({ length: sessions }), () =>
          Effect.tap(server.search, () => server.pass(apartMs)),
        );
        yield* server.pass(stoppedAfterMs);
        expect(server.seen.writes).toBe(1);
        yield* server.stop;
        yield* server.pass(waitedMs);
        const answers = yield* Effect.forEach(searches, server.finish);
        expect(server.seen.built).toBe(1);
        expect(server.seen).toMatchObject({ writes: 2, saved: 1 });
        for (const answer of answers) {
          expect(answer).toMatchObject({ found: true, savedBefore: 1 });
          expect(answer.tookMs).toBeLessThanOrEqual(
            sessions * apartMs + stoppedAfterMs + 7_200 + nextWriteMs,
          );
        }
      }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
    {
      runs: 40,
      regressions: {
        "a takeover between two looks": {
          sessions: 2,
          stoppedAfterMs: 1_000,
          apartMs: 400,
          waitedMs: 0,
          writeMs: 12_000,
          nextWriteMs: 50,
        },
      },
    },
  ),
});
