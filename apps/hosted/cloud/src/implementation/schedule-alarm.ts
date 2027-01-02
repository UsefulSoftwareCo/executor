import { Clock, Effect, Exit, Semaphore } from "effect";
import { defaultScheduleWorkerOptions } from "@executor-js/sdk/scheduling";
import {
  coordinatorCallMilliseconds,
  heldAlarmMilliseconds,
  quietPassMilliseconds,
  scheduleRecoveryMilliseconds,
} from "../contracts/schedules.ts";

export interface AlarmStorage<R> {
  readonly getAlarm: () => Effect.Effect<number | null, never, R>;
  readonly setAlarm: (at: number) => Effect.Effect<void, never, R>;
  readonly deleteAlarm: () => Effect.Effect<void, never, R>;
}

export interface WakeAlarm {
  readonly at: number;
  readonly pending: number | null;
  readonly armed: number;
}

// external: An alarm well past its time is held: the runtime can schedule a later time than the one
// it stores and reports (cloudflare/workerd#7330), and only writing a different time schedules it
// again. Until then nothing but the cron's look reaches the coordinator.
export const makeScheduleAlarm = <RS>(
  storage: AlarmStorage<RS>,
  dispatch: {
    readonly request: Effect.Effect<void>;
    readonly requested: Effect.Effect<boolean>;
  },
) =>
  Effect.gen(function* () {
    const changing = yield* Semaphore.make(1);
    let passes = 0;
    const held = (now: number, pending: number) =>
      passes === 0 && pending < now - heldAlarmMilliseconds;
    const soonest = Effect.map(
      Clock.currentTimeMillis,
      (now) => now + defaultScheduleWorkerOptions.pollMilliseconds,
    );
    const timeFor = (due: Date | null) =>
      Effect.gen(function* () {
        const first = yield* soonest;
        const latest = (yield* Clock.currentTimeMillis) + quietPassMilliseconds;
        return Math.min(Math.max(due?.getTime() ?? latest, first), latest);
      });
    const bringTo = (due: number) =>
      changing.withPermits(1)(
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          const pending = yield* storage.getAlarm();
          const late = pending !== null && held(now, pending);
          const armed = late ? now : pending === null || pending > due ? due : pending;
          if (armed !== pending) yield* storage.setAlarm(armed);
          if (late)
            yield* Effect.logWarning("Schedule alarm held past its time", {
              lateMs: now - pending,
            });
          return { at: now, pending, armed } satisfies WakeAlarm;
        }),
      );
    const change = Effect.gen(function* () {
      yield* dispatch.request;
      return yield* bringTo(yield* soonest);
    });
    return {
      change,
      look: <E, R, E2, R2>(
        next: Effect.Effect<Date | null, E, R>,
        overdue: Effect.Effect<boolean, E2, R2>,
      ) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          const pending = yield* storage.getAlarm();
          if (pending === null || held(now, pending)) return yield* change;
          if (pending <= (yield* soonest))
            return { at: now, pending, armed: pending } satisfies WakeAlarm;
          const seen = yield* Effect.all([next, overdue], { concurrency: "unbounded" }).pipe(
            Effect.timeout(coordinatorCallMilliseconds),
            Effect.tapCause(() => Effect.logWarning("Due schedules were not read")),
            Effect.exit,
          );
          if (Exit.isFailure(seen)) return yield* change;
          const [due, late] = seen.value;
          if (late) return yield* change;
          return yield* bringTo(yield* timeFor(due));
        }),
      plan: <E, R>(next: Effect.Effect<Date | null, E, R>) =>
        changing.withPermits(1)(
          Effect.gen(function* () {
            const due = yield* next.pipe(Effect.timeout(coordinatorCallMilliseconds));
            const requested = yield* dispatch.requested;
            yield* storage.setAlarm(requested ? yield* soonest : yield* timeFor(due));
          }),
        ),
      begin: Effect.acquireRelease(
        Effect.sync(() => {
          passes += 1;
        }),
        () =>
          Effect.sync(() => {
            passes -= 1;
          }),
      ).pipe(
        Effect.andThen(
          changing.withPermits(1)(
            Effect.flatMap(Clock.currentTimeMillis, (now) =>
              storage.setAlarm(now + scheduleRecoveryMilliseconds),
            ),
          ),
        ),
      ),
      stop: changing.withPermits(1)(storage.deleteAlarm()),
    };
  });
