import { Deferred, Effect } from "effect";

export interface AfterAnswer {
  readonly applies: Effect.Effect<boolean>;
  readonly run: (work: Effect.Effect<void>) => Effect.Effect<void>;
}

export interface RefreshLineLimits {
  readonly atOnce: number;
  readonly turnMs: number;
}

export const refreshLineLimits: RefreshLineLimits = { atOnce: 4, turnMs: 250 };

export const makeRefreshLine = (
  limits: RefreshLineLimits,
  background: (work: Effect.Effect<void>) => Effect.Effect<void>,
) => {
  const waiting: Array<Effect.Effect<void>> = [];
  let places = 0;
  const place = Effect.gen(function* () {
    for (let refresh = waiting.shift(); refresh !== undefined; refresh = waiting.shift()) {
      const ended = yield* Deferred.make<void>();
      yield* background(Effect.ensuring(refresh, Deferred.succeed(ended, undefined)));
      yield* Effect.timeoutOption(Deferred.await(ended), limits.turnMs);
    }
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        places -= 1;
      }),
    ),
  );
  return (refresh: Effect.Effect<void>): Effect.Effect<void> =>
    Effect.suspend(() => {
      waiting.push(refresh);
      if (places >= limits.atOnce) return Effect.void;
      places += 1;
      return background(place);
    });
};
