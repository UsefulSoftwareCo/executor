import { Clock, Effect } from "effect";

const holdMillis = 30_000;

export const holdPrograms = <R>(
  storage: {
    readonly getAlarm: () => Effect.Effect<number | null, never, R>;
    readonly setAlarm: (at: number) => Effect.Effect<void, never, R>;
  },
  programs: () => number,
) =>
  Effect.gen(function* () {
    if (programs() === 0) return;
    const now = yield* Clock.currentTimeMillis;
    const due = now + holdMillis;
    const set = yield* storage.getAlarm();
    if (set === null || set > due || set < now - holdMillis) yield* storage.setAlarm(due);
  });
