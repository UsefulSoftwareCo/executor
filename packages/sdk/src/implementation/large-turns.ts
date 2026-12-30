import { Clock, Effect } from "effect";
import type { LargeListingTurn, LargeListingTurns, LargeLoad } from "../contracts/declarations.ts";
import { type Handoff, makeHandoff } from "./handoff.ts";

interface Running {
  readonly until: number;
  readonly ended: Handoff<void>;
  readonly wanted: Handoff<void>;
}

const yieldMillis = 50;

export const makeLargeListingTurns = (): LargeListingTurns => {
  let current: Running | undefined;
  const readers = new Map<object, number>();
  const readersWait = (now: number) => {
    for (const [reader, until] of readers) if (until <= now) readers.delete(reader);
    return readers.size > 0;
  };
  const start = (now: number, turnMillis: number): LargeListingTurn => {
    const turn: Running = {
      until: now + turnMillis,
      ended: makeHandoff(),
      wanted: makeHandoff(),
    };
    current = turn;
    return {
      wanted: turn.wanted.await,
      end: Effect.suspend(() => {
        if (current === turn) current = undefined;
        return Effect.asVoid(turn.ended.settle(undefined));
      }),
    };
  };
  return {
    take: ({ waitMillis, turnMillis, yields, taken }) =>
      Effect.gen(function* () {
        const from = yield* Clock.currentTimeMillis;
        const reader = {};
        const attempt: Effect.Effect<boolean> = Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          const left = from + waitMillis - now;
          const running = current !== undefined && now < current.until ? current : undefined;
          const steps = yields();
          if (steps) readers.delete(reader);
          if (running === undefined && !(steps && readersWait(now))) {
            taken(start(now, turnMillis));
            return true;
          }
          if (left <= 0) return false;
          if (!steps) readers.set(reader, from + waitMillis);
          if (running === undefined) yield* Effect.sleep(Math.min(left, yieldMillis));
          else {
            if (!steps) yield* running.wanted.settle(undefined);
            yield* running.ended.await.pipe(
              Effect.catchDefect(() => Effect.sleep(yieldMillis)),
              Effect.timeoutOption(Math.min(left, running.until - now)),
            );
          }
          return yield* attempt;
        });
        return yield* attempt.pipe(Effect.ensuring(Effect.sync(() => readers.delete(reader))));
      }),
  };
};

export const makeLargeLoad = (): LargeLoad => {
  let turn: LargeListingTurn | undefined;
  let holds = 0;
  const end = Effect.suspend(() => {
    const ending = turn;
    turn = undefined;
    return ending === undefined ? Effect.void : ending.end;
  });
  return {
    began: undefined,
    readers: 0,
    found: makeHandoff(),
    taken: (next) => {
      turn = next;
    },
    turn: () => turn,
    end,
    hold: () => {
      holds += 1;
      let held = true;
      return Effect.suspend(() => {
        if (!held) return Effect.void;
        held = false;
        holds -= 1;
        return holds === 0 ? end : Effect.void;
      });
    },
  };
};

export const listingReaches = (tools: ReadonlyArray<unknown>, chars: number) => {
  let length = 0;
  for (const tool of tools) {
    length += JSON.stringify(tool).length;
    if (length >= chars) return true;
  }
  return false;
};
