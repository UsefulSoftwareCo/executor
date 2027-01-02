import { Deferred, Effect } from "effect";
import { maxWaitingChars, startsPerConfirmation } from "../contracts/call-turns.ts";

const afterLoopPass = (next: () => void) => void setTimeout(next, 0);

// external: while it has anything ready, timers included, Cloudflare can run for seconds without reading the network, and then it refuses new calls to the Durable Object for a while. A confirmed write has to come over the network, so waiting for one makes it read.
export const callTurns = (confirmed: () => Promise<void>) => {
  const waiting = { calls: 0, chars: 0 };
  const line = new Set<Deferred.Deferred<void>>();
  let taken = false;
  let opened = false;
  let unconfirmed = 0;
  const give = () => {
    const [first] = line;
    taken = first !== undefined;
    if (first === undefined) return;
    line.delete(first);
    Deferred.doneUnsafe(first, Effect.void);
  };
  const next = () => {
    unconfirmed = waiting.calls === 0 ? 0 : unconfirmed + 1;
    if (unconfirmed < startsPerConfirmation) return give();
    unconfirmed = 0;
    void Promise.resolve().then(confirmed).then(give, give);
  };
  return {
    join: () => {
      const turn = Deferred.makeUnsafe<void>();
      if (opened) Deferred.doneUnsafe(turn, Effect.void);
      else line.add(turn);
      if (!taken) give();
      let mine = true;
      const leave = (then: () => void) => () => {
        if (!mine) return;
        mine = false;
        if (!line.delete(turn)) afterLoopPass(then);
      };
      return { turn: Deferred.await(turn), pass: leave(next), passUnused: leave(give) };
    },
    open: () => {
      opened = true;
      const all = [...line];
      line.clear();
      for (const turn of all) Deferred.doneUnsafe(turn, Effect.void);
    },
    whileWaiting: <A, E, R>(
      chars: number,
      full: Effect.Effect<never, E> | undefined,
      wait: Effect.Effect<A, E, R>,
    ) =>
      Effect.acquireUseRelease(
        Effect.suspend(() => {
          if (full !== undefined && waiting.calls > 0 && waiting.chars + chars > maxWaitingChars)
            return full;
          waiting.calls += 1;
          waiting.chars += chars;
          return Effect.void;
        }),
        () => wait,
        () =>
          Effect.sync(() => {
            waiting.calls -= 1;
            waiting.chars -= chars;
          }),
      ),
  };
};
