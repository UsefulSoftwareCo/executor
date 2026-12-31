import { Clock, Context, Duration, Effect, Exit, Fiber, Option } from "effect";

type Sleeper = { readonly millis: number; readonly seq: number; readonly wake: () => void };

const hangAfter = Duration.seconds(60);
const hostHangAfter = Duration.minutes(10);

const makeWaits = () => {
  const sleepers = new Set<Sleeper>();
  const listeners = new Set<() => void>();
  const counters = { seq: 0 };
  const wait = (millis: number) =>
    Effect.callback<void>((resume) => {
      counters.seq += 1;
      const sleeper: Sleeper = { millis, seq: counters.seq, wake: () => resume(Effect.void) };
      sleepers.add(sleeper);
      for (const listener of listeners) listener();
      return Effect.sync(() => {
        sleepers.delete(sleeper);
      });
    });
  const parked = Effect.callback<void>((resume) => {
    if (sleepers.size > 0) return resume(Effect.void);
    const check = () => {
      if (sleepers.size === 0) return;
      listeners.delete(check);
      resume(Effect.void);
    };
    listeners.add(check);
    return Effect.sync(() => {
      listeners.delete(check);
    });
  });
  const wakeEarliest = () => {
    const [next] = [...sleepers].sort((a, b) => a.millis - b.millis || a.seq - b.seq);
    if (next === undefined) return 0;
    sleepers.delete(next);
    next.wake();
    return next.millis;
  };
  return { wait, parked, wakeEarliest };
};

const RequestWaits = Context.Reference<ReturnType<typeof makeWaits> | undefined>(
  "ci/surface/RequestWaits",
  { defaultValue: () => undefined },
);

const makeClock = (ambient: Clock.Clock, longPolls: ReadonlySet<number>): Clock.Clock => ({
  currentTimeMillisUnsafe: () => ambient.currentTimeMillisUnsafe(),
  currentTimeMillis: ambient.currentTimeMillis,
  currentTimeNanosUnsafe: () => ambient.currentTimeNanosUnsafe(),
  currentTimeNanos: ambient.currentTimeNanos,
  monotonicTimeNanosUnsafe: () => ambient.monotonicTimeNanosUnsafe(),
  monotonicTimeNanos: ambient.monotonicTimeNanos,
  sleep: (duration) =>
    Effect.withFiber((fiber) => {
      const millis = Duration.toMillis(duration);
      if (!(millis > 0)) return Effect.void;
      const waits = Context.get(fiber.context, RequestWaits);
      return waits !== undefined && longPolls.has(millis) ? waits.wait(millis) : Effect.never;
    }),
});

const failingAfter =
  (limit: Duration.Duration, clock: Clock.Clock, message: string) =>
  <A, E, R>(work: Effect.Effect<A, E, R>) =>
    work.pipe(
      Effect.timeoutOption(limit),
      Effect.flatMap(
        Option.match({
          onSome: Effect.succeed,
          onNone: () => Effect.die(message),
        }),
      ),
      Effect.provideService(Clock.Clock, clock),
    );

export type Answered<A> = { readonly value: A; readonly waitedMillis: number };

export type ProbeClock = {
  readonly answer: <A, E, R>(
    work: Effect.Effect<A, E, R>,
    label: string,
  ) => Effect.Effect<Answered<A>, E, R>;
};

export const onProbeClock = <A, E, R>(
  longPolls: ReadonlyArray<number>,
  host: (clock: ProbeClock) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const ambient = yield* Effect.clockWith(Effect.succeed);
    const hostClock = makeClock(ambient, new Set(longPolls));
    const answer: ProbeClock["answer"] = (work, label) =>
      Effect.gen(function* () {
        const waits = makeWaits();
        const fiber = yield* Effect.forkChild(
          work.pipe(
            Effect.provideService(Clock.Clock, hostClock),
            Effect.provideService(RequestWaits, waits),
          ),
        );
        const waited = { millis: 0 };
        while (true) {
          const next = yield* Effect.raceFirst(
            Fiber.await(fiber).pipe(Effect.map((exit) => ({ exit }))),
            waits.parked.pipe(Effect.as({ exit: undefined })),
          );
          if (next.exit !== undefined) {
            const value = yield* Exit.match(next.exit, {
              onSuccess: (value) => Effect.succeed(value),
              onFailure: (cause) => Effect.failCause(cause),
            });
            return { value, waitedMillis: waited.millis };
          }
          waited.millis += waits.wakeEarliest();
        }
      }).pipe(
        failingAfter(
          hangAfter,
          ambient,
          `${label} did not finish within ${Duration.format(hangAfter)}. The probe never fires a sleep unless its duration is a declared long-poll wait; if this route waits by design, pass its wait to onProbeClock as a long poll.`,
        ),
      );
    return yield* host({ answer }).pipe(
      Effect.provideService(Clock.Clock, hostClock),
      failingAfter(
        hostHangAfter,
        ambient,
        `The host did not start and answer its probes within ${Duration.format(hostHangAfter)}. No sleep fires while it starts, so that repeating jobs run once however long it takes; a start that waits for a sleep never finishes.`,
      ),
    );
  });
