import { Effect, Fiber } from "effect";

interface Running {
  readonly fiber: Fiber.Fiber<unknown, unknown>;
  waiters: number;
}

/**
 * Work that concurrent requests with the same key share, so a burst of identical requests
 * reaches a remote once.
 *
 * **Details**
 *
 * - The first request for a key runs the work in a fiber of its own, with that request's
 *   services; every request for the key while it runs waits for the same answer, success or
 *   failure. Callers must put everything the answer depends on (the member, their account, the
 *   capabilities sent) in the key.
 * - A waiter that is interrupted (its caller went away) stops only its own wait: the others
 *   still get the answer. Once nobody waits, the work is interrupted, so nothing runs on after
 *   every request for it has ended.
 * - Nothing is kept once the work ends: the next request for the key runs it again.
 */
export interface SharedWork {
  readonly run: <A, E, R>(key: string, work: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  /** How many keys have work running now, for tests. */
  readonly size: () => number;
}

export const make = (): SharedWork => {
  const running = new Map<string, Running>();
  const run = <A, E, R>(key: string, work: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        let entry = running.get(key);
        if (entry === undefined) {
          const fiber = yield* Effect.forkDetach(work);
          const created: Running = { fiber: fiber as Fiber.Fiber<unknown, unknown>, waiters: 0 };
          running.set(key, created);
          fiber.addObserver(() => {
            if (running.get(key) === created) running.delete(key);
          });
          entry = created;
        }
        const joined = entry;
        joined.waiters += 1;
        return yield* restore(Fiber.join(joined.fiber as Fiber.Fiber<A, E>)).pipe(
          Effect.ensuring(
            Effect.suspend(() => {
              joined.waiters -= 1;
              if (joined.waiters > 0 || joined.fiber.pollUnsafe() !== undefined) return Effect.void;
              if (running.get(key) === joined) running.delete(key);
              return Effect.asVoid(Effect.forkDetach(Fiber.interrupt(joined.fiber)));
            }),
          ),
        );
      }),
    );
  return { run, size: () => running.size };
};

/** One {@link SharedWork} per owner object (an app's `KeyValueStore`), so two apps never share. */
export const perOwner = () => {
  const owned = new WeakMap<object, SharedWork>();
  return (owner: object): SharedWork => {
    const found = owned.get(owner);
    if (found !== undefined) return found;
    const made = make();
    owned.set(owner, made);
    return made;
  };
};
