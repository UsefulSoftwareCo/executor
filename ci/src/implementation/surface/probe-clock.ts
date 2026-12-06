import { Clock, Duration, Effect, Exit, Fiber, Option } from "effect";

type Sleeper = { readonly millis: number; readonly seq: number; readonly wake: () => void };

const hangAfter = Duration.seconds(60);

const makeProbeClock = (ambient: Clock.Clock, longPolls: ReadonlySet<number>) => {
  const sleepers = new Set<Sleeper>();
  const listeners = new Set<() => void>();
  const counters = { seq: 0 };
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const clock: Clock.Clock = {
    currentTimeMillisUnsafe: () => ambient.currentTimeMillisUnsafe(),
    currentTimeMillis: ambient.currentTimeMillis,
    currentTimeNanosUnsafe: () => ambient.currentTimeNanosUnsafe(),
    currentTimeNanos: ambient.currentTimeNanos,
    monotonicTimeNanosUnsafe: () => ambient.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: ambient.monotonicTimeNanos,
    sleep: (duration) =>
      Effect.callback<void>((resume) => {
        const millis = Duration.toMillis(duration);
        if (!(millis > 0)) return resume(Effect.void);
        counters.seq += 1;
        const sleeper: Sleeper = { millis, seq: counters.seq, wake: () => resume(Effect.void) };
        if (!longPolls.has(millis)) return;
        sleepers.add(sleeper);
        notify();
        return Effect.sync(() => {
          sleepers.delete(sleeper);
        });
      }),
  };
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
  return { clock, parked, wakeEarliest };
};

export const runOnProbeClock = <A, E>(
  work: Effect.Effect<A, E>,
  label: string,
  longPolls: ReadonlySet<number>,
) =>
  Effect.gen(function* () {
    const ambient = yield* Effect.clockWith(Effect.succeed);
    const control = makeProbeClock(ambient, longPolls);
    const fiber = yield* Effect.forkChild(Effect.provideService(work, Clock.Clock, control.clock));
    const waited = { millis: 0 };
    while (true) {
      const next = yield* Effect.raceFirst(
        Fiber.await(fiber).pipe(Effect.map((exit) => ({ exit }))),
        control.parked.pipe(Effect.as({ exit: undefined })),
      );
      if (next.exit !== undefined) {
        const value = yield* Exit.match(next.exit, {
          onSuccess: (value) => Effect.succeed(value),
          onFailure: (cause) => Effect.failCause(cause),
        });
        return { value, waitedMillis: waited.millis };
      }
      waited.millis += control.wakeEarliest();
    }
  }).pipe(
    Effect.timeoutOption(hangAfter),
    Effect.flatMap(
      Option.match({
        onSome: Effect.succeed,
        onNone: () =>
          Effect.die(
            `${label} did not finish within ${Duration.format(hangAfter)}. The probe never fires a sleep unless its duration is a declared long-poll wait; if this route waits by design, pass its wait to describeServedHost as a long poll.`,
          ),
      }),
    ),
  );
