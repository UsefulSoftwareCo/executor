import { Clock, Effect, Exit, Option } from "effect";
import type { LiveWork } from "../contracts/declarations.ts";
import { makeHandoff } from "./handoff.ts";

const seenMillis = 1_000;
const goneMillis = 5_000;

export const joinLiveWork = <E, R>(
  running: Map<string, LiveWork>,
  key: string,
  work: Effect.Effect<void, E, R>,
): Effect.Effect<void, E, R> =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const started = running.get(key);
    if (started !== undefined && now - started.seen <= goneMillis) {
      const succeeded = yield* Effect.timeoutOption(started.done.await, seenMillis);
      if (Option.isSome(succeeded) && succeeded.value) return;
      return yield* joinLiveWork(running, key, work);
    }
    const done =
      started === undefined || started.done.isSettled() ? makeHandoff<boolean>() : started.done;
    const own: LiveWork = { done, seen: now };
    running.set(key, own);
    const alive = Effect.gen(function* () {
      yield* Effect.sleep(seenMillis);
      own.seen = yield* Clock.currentTimeMillis;
    }).pipe(Effect.forever);
    yield* work.pipe(
      Effect.raceFirst(alive),
      Effect.onExit((exit) =>
        Effect.suspend(() => {
          const current = running.get(key) === own;
          if (current) running.delete(key);
          return current || Exit.isSuccess(exit)
            ? own.done.settle(Exit.isSuccess(exit))
            : Effect.void;
        }),
      ),
    );
  });
