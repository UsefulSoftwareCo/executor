import { Clock, Effect } from "effect";
import { TestClock } from "effect/testing";
import { makeRefreshLine, refreshLineLimits } from "../src/node/refresh-line.ts";

export type RefreshLasts = number | "never";

export const refreshStarts = (refreshes: ReadonlyArray<RefreshLasts>) =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const began = yield* Clock.currentTimeMillis;
    const started: Array<readonly [number, number]> = [];
    const refreshSoon = makeRefreshLine(refreshLineLimits, (work) =>
      Effect.asVoid(Effect.forkIn(work, scope)),
    );
    for (const [index, lasts] of refreshes.entries())
      yield* refreshSoon(
        Effect.gen(function* () {
          started.push([index, (yield* Clock.currentTimeMillis) - began]);
          yield* lasts === "never" ? Effect.never : Effect.sleep(lasts);
        }),
      );
    for (let turns = 0; turns <= refreshes.length; turns += 1)
      yield* TestClock.adjust(refreshLineLimits.turnMs);
    return started;
  }).pipe(Effect.scoped);
