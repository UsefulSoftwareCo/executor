import { expect } from "@effect/vitest";
import { makeControlledClock, property, tests } from "@executor-js/lab";
import { Clock, Deferred, Duration, Effect, Fiber, Schema } from "effect";
import {
  arrived,
  busySupervisor,
  type BusySupervisor,
  cutOff,
  longestWaitMs,
  loopPasses,
  maxCallsInOneLife,
  maxWaitingChars,
  microtasks,
  startsPerConfirmation,
} from "../testing/busy-supervisor.ts";
import declarations from "./call-turns.verifies.ts";

const between = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));
const upTo = (count: number) => Array.from({ length: count }, (_, index) => index);
const together = { concurrency: "unbounded" } as const;
const started = (events: ReadonlyArray<string>) =>
  events.filter((event) => event.startsWith("start ")).map((event) => Number(event.slice(6)));
const turnsIn = (events: ReadonlyArray<string>) =>
  events.filter((event) => !["restart", "confirmed"].includes(event));
const lives = (events: ReadonlyArray<string>) =>
  events
    .join()
    .split("restart")
    .map((life) => life.split("start ").length - 1)
    .filter((calls) => calls > 0);

tests(declarations, {
  "one-start-at-a-time": property(
    { calls: between(2, 40), steps: between(0, 100) },
    ({ calls, steps }) =>
      Effect.gen(function* () {
        const app = yield* busySupervisor({ handle: () => microtasks(steps) });
        yield* Effect.forEach(upTo(calls), (call) => app.deliver(call), together);
        expect(turnsIn(app.events)).toEqual(
          upTo(calls).flatMap((call) => [`start ${call}`, `answer ${call}`]),
        );
      }),
  ),
  "a-held-up-group-starts-in-turn": property(
    {
      groups: Schema.Array(
        Schema.Struct({
          calls: between(1, 12),
          identity: Schema.Literals(["one", "two"]),
          concurrent: Schema.Boolean,
        }),
      ).check(Schema.isMinLength(1), Schema.isMaxLength(5)),
      writes: Schema.Boolean,
      alarmPasses: between(0, 5),
    },
    ({ groups, writes, alarmPasses }) =>
      Effect.gen(function* () {
        const first = yield* Deferred.make<void>();
        const app = yield* busySupervisor({
          writes,
          alarmPasses,
          handle: (call) => (call === 0 ? Deferred.await(first) : Effect.void),
        });
        const held = yield* arrived(app.deliver(0, { concurrent: false, write: false }));
        const waiting = groups.flatMap(({ calls, ...kind }) => upTo(calls).map(() => kind));
        const others = yield* arrived(
          Effect.forEach(waiting, (kind, index) => app.deliver(index + 1, kind), together),
        );
        expect(turnsIn(app.events)).toEqual(["start 0"]);
        yield* Deferred.succeed(first, undefined);
        yield* Fiber.join(held);
        yield* Fiber.join(others);
        const turns = turnsIn(app.events).slice(1);
        const order = started(turns);
        expect(turns).toEqual([
          "answer 0",
          ...order.flatMap((call) => [`start ${call}`, `answer ${call}`]),
        ]);
        expect(order.toSorted((left, right) => left - right)).toEqual(
          waiting.map((_, index) => index + 1),
        );
      }),
  ),
  "starts-wait-for-the-network": property(
    { calls: between(2, 60), alone: between(1, 9), storageFails: Schema.Boolean },
    ({ calls, alone, storageFails }) =>
      Effect.gen(function* () {
        const app = yield* busySupervisor({ storageFails, handle: () => Effect.void });
        yield* Effect.forEach(upTo(alone), (call) =>
          Effect.andThen(app.deliver(call), loopPasses(2)),
        );
        expect(app.events).not.toContain("confirmed");
        const answers = yield* Effect.forEach(upTo(calls), (call) => app.deliver(call), together);
        expect(answers).toEqual(upTo(calls).map(() => "answered"));
        const between = app.events.join().split("confirmed").slice(0, -1);
        expect(between).toHaveLength(Math.floor((calls - 1) / startsPerConfirmation));
        const starts = between.map((events) => events.split("start ").length - 1);
        expect(starts.slice(1)).toEqual(starts.slice(1).map(() => startsPerConfirmation));
      }),
  ),
  "waiting-handlers-hold-nobody-up": property({ calls: between(2, 40) }, ({ calls }) =>
    Effect.gen(function* () {
      const last = yield* Deferred.make<void>();
      const app = yield* busySupervisor({ handle: () => Deferred.await(last) });
      const answers = yield* arrived(
        Effect.forEach(upTo(calls), (call) => app.deliver(call), together),
      );
      yield* loopPasses(4 * calls);
      const begun = started(app.events);
      yield* Deferred.succeed(last, undefined);
      expect(yield* Fiber.join(answers)).toEqual(upTo(calls).map(() => "answered"));
      expect(begun).toEqual(upTo(calls));
    }),
  ),
  "a-cancelled-call-gives-its-turn-away": property(
    { calls: between(3, 30), cancelled: Schema.Array(between(1, 29)) },
    ({ calls, cancelled }) =>
      Effect.gen(function* () {
        const gone = new Set(cancelled.filter((call) => call < calls));
        const app = yield* busySupervisor({
          handle: (call, cancel) =>
            call === 0 ? Effect.forEach(gone, cancel, { discard: true }) : Effect.void,
        });
        yield* arrived(
          Effect.forEach(upTo(calls), (call) => Effect.exit(app.deliver(call)), together),
        );
        yield* loopPasses(4 * calls);
        expect(started(app.events)).toEqual(upTo(calls).filter((call) => !gone.has(call)));
      }),
  ),
  "a-call-cut-off-anywhere-blocks-nobody": property(
    {},
    () =>
      Effect.forEach(upTo(180), (yieldsAfter) =>
        Effect.gen(function* () {
          const app = yield* busySupervisor({ handle: () => Effect.void });
          yield* cutOff(
            app.deliver(0, {
              write: yieldsAfter % 2 === 0,
              yieldsAfter: 1 + Math.floor(yieldsAfter / 2),
            }),
          );
          yield* arrived(app.deliver(1));
          yield* loopPasses(2);
          expect({ yieldsAfter, last: started(app.events).at(-1) }).toEqual({
            yieldsAfter,
            last: 1,
          });
        }),
      ),
    { runs: 1 },
  ),
  "a-full-queue-refuses": property(
    {
      calls: between(2, 12),
      sixths: between(1, 7),
      firstHolds: Schema.Boolean,
      refusable: Schema.Boolean,
    },
    ({ calls, sixths, firstHolds, refusable }) =>
      Effect.gen(function* () {
        const first = yield* Deferred.make<void>();
        const app = yield* busySupervisor({
          handle: (call) => (call === 0 ? Deferred.await(first) : Effect.void),
        });
        const chars = Math.floor((maxWaitingChars * sixths) / 6);
        const answers = yield* arrived(
          Effect.forEach(
            upTo(calls),
            (call) => app.deliver(call, { chars, refusable, concurrent: !firstHolds || call > 0 }),
            together,
          ),
        );
        yield* Deferred.succeed(first, undefined);
        const taken = refusable ? Math.min(calls, 1 + Math.max(1, Math.floor(6 / sixths))) : calls;
        expect(yield* Fiber.join(answers)).toEqual(
          upTo(calls).map((call) => (call < taken ? "answered" : "turned-away")),
        );
        expect(started(app.events)).toEqual(upTo(taken));
      }),
    { runs: 24 },
  ),
  "a-delivery-waits-while-somebody-waits-for-it": property(
    { calls: between(1, 20), seconds: between(0, 120), refusable: Schema.Boolean },
    ({ calls, seconds, refusable }) =>
      Effect.gen(function* () {
        const clock = yield* makeControlledClock(yield* Clock.currentTimeMillis);
        const reading = yield* Deferred.make<void>();
        const app = yield* busySupervisor({
          handle: (call) => (call === 0 ? Deferred.await(reading) : Effect.void),
        });
        const first = yield* arrived(app.deliver(0, { concurrent: false }));
        const wait = (from: number) =>
          arrived(
            Effect.forEach(
              upTo(calls),
              (call) => app.deliver(from + call, { refusable }),
              together,
            ),
          );
        const early = yield* wait(1);
        yield* clock.advance(Duration.seconds(seconds));
        const late = yield* wait(1 + calls);
        yield* Deferred.succeed(reading, undefined);
        yield* Fiber.join(first);
        const inTime = !refusable || seconds * 1_000 <= longestWaitMs;
        expect(yield* Fiber.join(early)).toEqual(
          upTo(calls).map(() => (inTime ? "answered" : "turned-away")),
        );
        expect(yield* Fiber.join(late)).toEqual(upTo(calls).map(() => "answered"));
        const starts = 1 + calls + (inTime ? calls : 0);
        expect(started(app.events)).toHaveLength(starts);
        expect(app.events.filter((event) => event === "confirmed").length).toBeLessThanOrEqual(
          Math.floor(starts / startsPerConfirmation),
        );
      }),
    { runs: 40 },
  ),
  "waiting-writes-share-a-notice": property(
    { calls: between(2, 40), cancelled: Schema.Array(between(1, 39)), erased: Schema.Boolean },
    ({ calls, cancelled, erased }) =>
      Effect.gen(function* () {
        const gone = new Set(cancelled.filter((call) => call < calls));
        const owed: Array<boolean> = [];
        const app = yield* busySupervisor({
          writes: true,
          handle: (call, cancel, announced) =>
            Effect.sync(() => owed.push(announced())).pipe(
              Effect.andThen(
                call === 0 ? Effect.forEach(gone, cancel, { discard: true }) : Effect.void,
              ),
            ),
        });
        yield* Effect.forEach(upTo(calls), (call) => Effect.exit(app.deliver(call)), together);
        const ran = calls - gone.size;
        expect(owed).toEqual(upTo(ran).map(() => true));
        expect(app.alarm.times).toBe(1);
        expect(app.stored.get("revision")).toBe(ran);
        expect(app.alarm.set).toBe(app.stored.get("pending"));
        if (gone.size === 0) expect(app.alarm.set).toBe(false);
        yield* loopPasses(1);
        if (erased) expect(yield* app.erase).toBe(true);
        yield* app.deliver(calls);
        expect(owed).toHaveLength(ran + 1);
        expect(owed.at(-1)).toBe(true);
        yield* app.recover;
        expect([app.alarm.set, app.stored.get("pending")]).toEqual([false, false]);
      }),
  ),
  "an-owed-change-waits-for-no-writer": property({ waiting: between(1, 20) }, ({ waiting }) =>
    Effect.gen(function* () {
      const reading = yield* Deferred.make<void>();
      const app = yield* busySupervisor({
        handle: (call) => (call === 0 ? Deferred.await(reading) : Effect.void),
      });
      const read = yield* arrived(app.deliver(0));
      app.failing.changes = 1;
      expect(yield* app.deliver(1, { write: true })).toBe("answered");
      const writes = yield* arrived(
        Effect.forEach(
          upTo(waiting),
          (index) => app.deliver(index + 2, { write: true, identity: "two" }),
          together,
        ),
      );
      const owed = [app.stored.get("revision"), app.stored.get("pending")];
      yield* app.recover;
      const announced = [app.stored.get("revision"), app.stored.get("pending")];
      yield* Deferred.succeed(reading, undefined);
      expect({ owed, announced }).toEqual({ owed: [undefined, true], announced: [1, false] });
      yield* Fiber.join(read);
      yield* Fiber.join(writes);
      expect([app.stored.get("revision"), app.stored.get("pending")]).toEqual([1 + waiting, false]);
    }),
  ),
  "a-reset-object-ends-itself": property(
    { waiting: between(1, 60), write: Schema.Boolean },
    ({ waiting, write }) =>
      Effect.gen(function* () {
        const app: BusySupervisor = yield* busySupervisor({
          handle: () => Effect.sync(() => void (app.failing.reset = true)),
        });
        const answers = yield* Effect.forEach(
          upTo(1 + waiting),
          (call) => app.deliver(call, { write }),
          together,
        );
        expect(answers).toEqual(["answered", ...upTo(waiting).map(() => "turned-away, ending")]);
        expect(yield* app.deliver(100, { write, refusable: false })).toBe("storage");
        expect(started(app.events)).toEqual([0]);
        yield* app.settled;
        expect(app.events.at(-1)).toBe("ended: Durable Object reset because its code was updated.");
      }),
    { runs: 20 },
  ),
  "a-reset-answers-calls-not-let-in": property(
    { waiting: between(1, 20), alone: Schema.Boolean },
    ({ waiting, alone }) =>
      Effect.gen(function* () {
        const reading = yield* Deferred.make<void>();
        const answers: Array<string> = [];
        const app = yield* busySupervisor({ handle: () => Deferred.await(reading) });
        const first = yield* arrived(app.deliver(0));
        const held = (call: number) =>
          app
            .deliver(call, alone ? { concurrent: false } : { identity: "two" })
            .pipe(Effect.tap((answer) => Effect.sync(() => answers.push(answer))));
        const others = yield* arrived(
          Effect.forEach(upTo(waiting), (index) => held(index + 1), together),
        );
        app.failing.reset = true;
        yield* arrived(Effect.ignore(app.recover));
        const answered = [...answers];
        const late = yield* arrived(held(100));
        const last = answers.slice(answered.length);
        yield* Deferred.succeed(reading, undefined);
        yield* Effect.forEach([first, late], (call) => Fiber.join(call));
        yield* Fiber.join(others);
        expect(answered).toEqual(upTo(waiting).map(() => "turned-away, ending"));
        expect(last).toEqual(["turned-away, ending"]);
        expect(started(app.events)).toEqual([0]);
      }),
    { runs: 20 },
  ),
  "a-reset-ends-waits-for-storage": property(
    { waiting: between(1, 20), write: Schema.Boolean },
    ({ waiting, write }) =>
      Effect.gen(function* () {
        const reading = yield* Deferred.make<void>();
        const answers: Array<string> = [];
        const app = yield* busySupervisor({ writes: write, handle: () => Effect.void });
        app.failing.read = Deferred.await(reading);
        const calls = yield* arrived(
          Effect.forEach(
            upTo(waiting),
            (call) =>
              app
                .deliver(call)
                .pipe(Effect.tap((answer) => Effect.sync(() => answers.push(answer)))),
            together,
          ),
        );
        expect(answers).toEqual([]);
        app.failing.reset = true;
        yield* arrived(Effect.ignore(app.recover));
        const answered = [...answers];
        yield* Deferred.succeed(reading, undefined);
        yield* Fiber.join(calls);
        expect(answered).toEqual(upTo(waiting).map(() => "turned-away, ending"));
        expect(started(app.events)).toEqual([]);
      }),
    { runs: 20 },
  ),
  "a-reset-stops-calls-about-to-start": property(
    { waiting: between(1, 10), refusable: Schema.Boolean },
    ({ waiting, refusable }) =>
      Effect.gen(function* () {
        const reading = yield* Deferred.make<void>();
        const app: BusySupervisor = yield* busySupervisor({
          writes: true,
          handle: () => Effect.sync(() => void (app.failing.read = Deferred.await(reading))),
        });
        const first = yield* arrived(app.deliver(0));
        const others = yield* arrived(
          Effect.forEach(upTo(waiting), (index) => app.deliver(index + 1, { refusable }), together),
        );
        app.failing.reset = true;
        yield* Deferred.succeed(reading, undefined);
        expect(yield* Fiber.join(first)).toBe("answered");
        expect(yield* Fiber.join(others)).toEqual(
          upTo(waiting).map(() => (refusable ? "turned-away, ending" : "storage")),
        );
        expect(started(app.events)).toEqual([0]);
      }),
    { runs: 20 },
  ),
  "waiting-calls-share-a-start": property(
    { alone: between(1, 6), calls: between(2, 250) },
    (input) =>
      Effect.gen(function* () {
        const app = yield* busySupervisor({ handle: () => Effect.void });
        yield* Effect.forEach(upTo(input.alone), (call) => app.deliver(call));
        expect(lives(app.events)).toEqual(upTo(input.alone).map(() => 1));
        yield* Effect.forEach(upTo(input.calls), (call) => app.deliver(call), together);
        const served = lives(app.events).slice(input.alone - 1);
        expect(served.length).toBeLessThanOrEqual(2 + Math.ceil(input.calls / maxCallsInOneLife));
        expect(Math.max(...served)).toBeLessThanOrEqual(maxCallsInOneLife);
      }),
    { runs: 25 },
  ),
});
