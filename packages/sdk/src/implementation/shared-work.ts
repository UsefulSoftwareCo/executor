import { Effect, Exit, Option } from "effect";
import { type Handoff, makeHandoff } from "./handoff.ts";

const joinMillis = 2_500;

export interface SharedWork<K, A> {
  readonly get: (key: K) => Handoff<{ readonly value: A } | undefined> | undefined;
  readonly set: (key: K, running: Handoff<{ readonly value: A } | undefined>) => unknown;
  readonly delete: (key: K) => unknown;
}

export const joinWork = <K, A, E, R>(
  running: SharedWork<K, A>,
  key: K,
  work: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.suspend(() => {
    const started = running.get(key);
    if (started !== undefined)
      return Effect.flatMap(Effect.timeoutOption(started.await, joinMillis), (done) => {
        if (Option.isSome(done) && done.value !== undefined)
          return Effect.succeed(done.value.value);
        if (running.get(key) === started) running.delete(key);
        return joinWork(running, key, work);
      });
    const done = makeHandoff<{ readonly value: A } | undefined>();
    running.set(key, done);
    return work.pipe(
      Effect.onExit((exit) =>
        Effect.suspend(() => {
          if (running.get(key) === done) running.delete(key);
          return done.settle(Exit.isSuccess(exit) ? { value: exit.value } : undefined);
        }),
      ),
    );
  });
