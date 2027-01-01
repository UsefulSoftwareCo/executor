import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Deferred, Effect, Exit, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { ToolCallLogBusy, toolCallTurns } from "../../server/src/contracts/tool-call-log.ts";
import { inTurn } from "../../server/src/implementation/tool-call-log-turns.ts";
import { scratchPostgres } from "../testing/scratch-postgres.ts";
import declarations from "./tool-call-log-turns.verifies.ts";

const { atOnce } = toolCallTurns;

const reads = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return <A, E, R>(organization: string, reading: Effect.Effect<A, E, R>, waitMs = 60_000) =>
    inTurn(sql, organization, sql`set local statement_timeout = 5000`, reading, {
      atOnce,
      waitMs,
      retryMs: 20,
    });
});

const turnsTaken = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql`select objid from pg_locks where locktype = 'advisory'`;
});

tests(declarations, {
  "one-organization-leaves-room-for-others": property(
    { waiting: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 12 })) },
    ({ waiting }) =>
      Effect.gen(function* () {
        const read = yield* reads;
        const full = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const readers = Array.from({ length: atOnce + waiting }, (_, reader) => reader);
        let running = 0;
        let most = 0;
        const [answers, other] = yield* Effect.all(
          [
            Effect.forEach(
              readers,
              (reader) =>
                read(
                  "here",
                  Effect.gen(function* () {
                    running += 1;
                    most = Math.max(most, running);
                    if (running === atOnce) yield* Deferred.succeed(full, undefined);
                    if (running > atOnce) yield* Deferred.succeed(release, undefined);
                    yield* Deferred.await(release);
                    running -= 1;
                    return reader;
                  }),
                ),
              { concurrency: "unbounded" },
            ),
            Deferred.await(full).pipe(
              Effect.andThen(
                Effect.forEach([1, 2, 3, 4, 5], () =>
                  read(
                    "elsewhere",
                    Effect.sync(() => running),
                  ),
                ),
              ),
              Effect.ensuring(Deferred.succeed(release, undefined)),
            ),
          ],
          { concurrency: "unbounded" },
        );
        expect(answers).toEqual(readers);
        expect(most).toBe(atOnce);
        expect(other).toEqual([1, 2, 3, 4, 5].map(() => atOnce));
      }).pipe(Effect.provide(scratchPostgres), TestClock.withLive),
    { runs: 5 },
  ),
  "a-turn-is-free-however-its-read-ends": property(
    { ending: Schema.Literals(["succeeds", "fails", "is cancelled"]) },
    ({ ending }) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const read = yield* reads;
        const full = yield* Deferred.make<void>();
        const end = yield* Deferred.make<void>();
        let running = 0;
        const taken = Effect.gen(function* () {
          running += 1;
          if (running === atOnce) yield* Deferred.succeed(full, undefined);
          yield* ending === "is cancelled" ? Effect.never : Deferred.await(end);
          yield* ending === "fails" ? Effect.fail("failed") : Effect.void;
        });
        const ended =
          ending === "is cancelled"
            ? Effect.raceFirst(read("here", taken), Deferred.await(end))
            : read("here", taken);
        const [, late] = yield* Effect.all(
          [
            Effect.forEach(Array.from({ length: atOnce }), () => Effect.exit(ended), {
              concurrency: "unbounded",
            }),
            Deferred.await(full).pipe(
              Effect.andThen(Effect.exit(read("here", Effect.succeed("answered"), 100))),
              Effect.ensuring(Deferred.succeed(end, undefined)),
            ),
          ],
          { concurrency: "unbounded" },
        );
        expect(late).toEqual(Exit.fail(new ToolCallLogBusy()));
        const within = (waitMs: number) => ({ atOnce, waitMs, retryMs: 20 });
        const answered = Effect.succeed("answered");
        const slowStart = inTurn(sql, "here", sql`select pg_sleep(0.5)`, answered, within(100));
        expect(yield* Effect.exit(slowStart)).toEqual(Exit.fail(new ToolCallLogBusy()));
        const reading = Effect.andThen(sql`select pg_sleep(2)`, answered);
        const slowRead = inTurn(sql, "here", Effect.void, reading, within(1_500));
        expect(yield* slowRead).toBe("answered");
        expect(yield* turnsTaken).toEqual([]);
        expect(yield* read("here", Effect.succeed("answered"))).toBe("answered");
      }).pipe(Effect.provide(scratchPostgres), TestClock.withLive),
    { runs: 6 },
  ),
});
