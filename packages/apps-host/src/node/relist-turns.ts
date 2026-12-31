import { Clock, Deferred, Effect, Semaphore } from "effect";

export interface RelistTurnLimits {
  readonly turnMs: number;
  readonly quietMs: number;
  readonly longestWaitMs: number;
}

// external: one workerd thread runs every app of a Local or self-hosted Executor, so a tool call waits behind each app starting to list its tools. A turn has to outlast an app's start on a slow machine: with turns of one second on half a processor core, ten apps started at once and calls waited behind all of them.
export const relistTurnLimits: RelistTurnLimits = {
  turnMs: 2_000,
  quietMs: 2_000,
  longestWaitMs: 5_000,
};

export const makeRelistTurns = (
  limits: RelistTurnLimits,
  background: (work: Effect.Effect<void>) => Effect.Effect<void>,
) =>
  Effect.gen(function* () {
    const turns = yield* Semaphore.make(1);
    const waiting = new Map<
      string,
      { readonly relist: Effect.Effect<unknown>; readonly waitsUntil: number }
    >();
    const elapsed = Effect.map(Clock.monotonicTimeNanos, (nanos) => Number(nanos) / 1_000_000);
    let calls = 0;
    let activeAt = yield* elapsed;
    const active = Effect.map(elapsed, (now) => {
      activeAt = now;
    });
    const callsPaused = (until: number) =>
      Effect.gen(function* () {
        while (true) {
          const now = yield* elapsed;
          const quietIn = calls > 0 ? limits.quietMs : activeAt + limits.quietMs - now;
          if (quietIn <= 0 || now >= until) return;
          yield* Effect.sleep(Math.min(quietIn, until - now));
        }
      });
    const turn = Effect.gen(function* () {
      const [first] = waiting;
      if (first === undefined) return;
      const [app, { relist, waitsUntil }] = first;
      yield* callsPaused(waitsUntil);
      waiting.delete(app);
      const ended = yield* Deferred.make<void>();
      yield* background(Effect.ensuring(Effect.asVoid(relist), Deferred.succeed(ended, undefined)));
      yield* Effect.timeoutOption(Deferred.await(ended), limits.turnMs);
    });
    return {
      duringCall: <A, E, R>(call: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
        Effect.acquireUseRelease(
          Effect.sync(() => {
            calls += 1;
          }),
          () => call,
          () =>
            Effect.map(active, () => {
              calls -= 1;
            }),
        ),
      inTurn: (app: string, relist: Effect.Effect<unknown>): Effect.Effect<void> =>
        Effect.uninterruptible(
          Effect.gen(function* () {
            if (waiting.has(app)) return;
            yield* active;
            waiting.set(app, { relist, waitsUntil: activeAt + limits.longestWaitMs });
            yield* background(turns.withPermit(turn));
          }),
        ),
    };
  });
