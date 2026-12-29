import { expect } from "@effect/vitest";
import type { CacheCommand } from "@executor-js/app-cache/contracts";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { nodeSqliteCache } from "../../../../packages/app-cache/testing/node-sqlite.ts";
import { supervisorCalls } from "../testing/dropped-calls.ts";
import declarations from "./cache-calls.verifies.ts";

const key = "a".repeat(64);
const lease = "lease";
const entry = { value: "stored", version: "1", freshUntil: 1, staleUntil: 2 };
const reads: ReadonlyArray<CacheCommand> = [
  { operation: "read", keys: [key] },
  { operation: "acquire", key, refresh: false },
];
const others: ReadonlyArray<CacheCommand> = [
  { operation: "claim", key, version: null },
  { operation: "publish", key, lease, entry },
  { operation: "release", key, lease },
  { operation: "renew", key, lease },
  { operation: "write", entries: [{ key, entry }] },
  { operation: "invalidate", key },
];
const lost = { message: "Network connection lost.", retryable: true };
const busy = { message: "Durable Object is overloaded.", overloaded: true };

tests(declarations, {
  "dropped-reads-run-once-more": property({}, () =>
    Effect.gen(function* () {
      const calls = supervisorCalls(() => Effect.succeed("answered"));
      yield* Effect.forEach(reads, (command) =>
        Effect.gen(function* () {
          calls.received.length = 0;
          yield* calls.dropNext(lost);
          expect(yield* calls.run(command)).toEqual({
            answer: "answered",
            recorded: {
              "cache.dropped": "disconnected",
              "cache.dropped.overloaded": false,
              "cache.dropped.retryable": true,
              "cache.dropped.remote": false,
              "cache.repeated": true,
            },
          });
          const [first, second, ...more] = calls.received;
          expect(more).toEqual([]);
          expect(second?.stub).toBe((first?.stub ?? 0) + 1);
          const waited = (second?.at ?? 0) - (first?.at ?? 0);
          expect(waited).toBeGreaterThanOrEqual(100);
          expect(waited).toBeLessThanOrEqual(500);
        }),
      );
      yield* Effect.forEach(
        [
          ...others.map((command) => ({ command, drop: lost })),
          ...reads.map((command) => ({ command, drop: busy })),
        ],
        ({ command, drop }) =>
          Effect.gen(function* () {
            calls.received.length = 0;
            yield* calls.dropNext(drop);
            const { answer, recorded } = yield* calls.run(command);
            expect(answer).toBe("failed");
            expect(recorded["cache.repeated"]).toBeUndefined();
            expect(calls.received).toHaveLength(1);
            expect((yield* calls.run(command)).answer).toBe("answered");
          }),
      );
      const burst = supervisorCalls(() => Effect.succeed("answered"));
      yield* burst.dropNext(lost);
      const together = [...reads, ...reads, ...others];
      expect(yield* burst.runTogether(together)).toEqual([
        ...reads.map(() => "answered"),
        ...reads.map(() => "answered"),
        ...others.map(() => "failed"),
      ]);
      expect(burst.received.map(({ stub }) => stub)).toEqual([
        ...together.map(() => 1),
        ...[...reads, ...reads].map(() => 2),
      ]);
      const refused = supervisorCalls(() => Effect.fail("refused"));
      yield* Effect.forEach(reads, (command) => refused.run(command));
      expect(refused.received.map(({ stub }) => stub)).toEqual([1, 1]);
    }),
  ),
  "a-lost-answer-never-gives-two-loads": property({ refresh: Schema.Boolean }, ({ refresh }) =>
    Effect.gen(function* () {
      const cache = yield* nodeSqliteCache;
      const rows = () => cache.all("SELECT key, value, version, lease FROM executor_cache");
      const calls = supervisorCalls((command) =>
        cache.execute("test", command).pipe(Effect.map(({ reply }) => reply)),
      );
      yield* calls.dropNext(lost, true);
      const { answer } = yield* calls.run({ operation: "acquire", key, refresh });
      expect(answer).toEqual({ entry: null, lease: null });
      expect(rows()).toEqual([
        { key, value: null, version: expect.any(String), lease: expect.any(String) },
      ]);
    }).pipe(Effect.scoped),
  ),
});
