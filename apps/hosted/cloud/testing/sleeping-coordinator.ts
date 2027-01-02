import type { makeControlledClock } from "@executor-js/lab";
import { Clock, Effect, Option } from "effect";
import { makeScheduleAlarm } from "../src/implementation/schedule-alarm.ts";
import { makeScheduleDispatch } from "../src/implementation/schedule-dispatch.ts";

const minute = 60_000;
const planned = ({ kind }: Work) => kind === "schedule" || kind === "delivery";

export interface Work {
  readonly kind: "schedule" | "delivery" | "webhook source" | "subscription";
  readonly written: number;
  readonly due: number;
  readonly dueBefore: number | undefined;
  readonly wakeLost: boolean;
}

export interface Trouble {
  readonly restartsAt?: number;
  readonly forgetsAt?: number;
  readonly holdsFrom?: number;
  readonly outage?: { readonly from: number; readonly until: number };
}

export const coordinatorFor = (
  clock: Effect.Success<ReturnType<typeof makeControlledClock>>,
  length: number,
  work: ReadonlyArray<Work>,
  trouble: Trouble = {},
  inherited: number | null = null,
) =>
  Effect.gen(function* () {
    const begun = yield* clock.now;
    const passed = Effect.map(Clock.currentTimeMillis, (now) => now - begun);
    const started = new Map<Work, number>();
    let alarm: number | null = inherited === null ? null : begun + inherited;
    let heldBack = false;
    const passes: Array<number> = [];
    let looks = 0;
    const storage = {
      getAlarm: () => Effect.sync(() => alarm),
      setAlarm: (at: number) =>
        Effect.sync(() => {
          alarm = at;
          heldBack = false;
        }),
      deleteAlarm: () =>
        Effect.sync(() => {
          alarm = null;
        }),
    };
    const waiting = Effect.gen(function* () {
      const now = yield* passed;
      const { outage } = trouble;
      if (outage !== undefined && now >= outage.from && now < outage.until)
        return yield* Effect.fail("storage");
      return work.flatMap((each) => {
        const due = now >= each.written ? each.due : each.dueBefore;
        return due === undefined || started.has(each)
          ? []
          : [{ each, due, planned: planned(each) }];
      });
    });
    const next = Effect.map(waiting, (all) => {
      const due = all.flatMap((item) => (item.planned ? [item.due] : []));
      return due.length === 0 ? null : new Date(begun + Math.min(...due));
    });
    const overdue = Effect.gen(function* () {
      looks += 1;
      const now = yield* passed;
      return (yield* waiting).some((item) => !item.planned && item.due <= now);
    });
    const pass = Effect.gen(function* () {
      const now = yield* passed;
      passes.push(now);
      for (const { each, due } of yield* waiting) if (due <= now) started.set(each, now);
    });
    const object = Effect.gen(function* () {
      const dispatch = yield* makeScheduleDispatch;
      return { dispatch, alarm: yield* makeScheduleAlarm(storage, dispatch) };
    });
    let coordinator = yield* object;
    const events: Array<{ readonly at: number; readonly run: Effect.Effect<unknown> }> = [];
    for (let at = minute / 2; at < length; at += minute)
      events.push({ at, run: Effect.suspend(() => coordinator.alarm.look(next, overdue)) });
    for (const each of work)
      if (!each.wakeLost)
        events.push({ at: each.written, run: Effect.suspend(() => coordinator.alarm.change) });
    if (trouble.restartsAt !== undefined)
      events.push({
        at: trouble.restartsAt,
        run: Effect.map(object, (made) => {
          coordinator = made;
        }),
      });
    if (trouble.forgetsAt !== undefined)
      events.push({ at: trouble.forgetsAt, run: storage.deleteAlarm() });
    if (trouble.holdsFrom !== undefined)
      events.push({
        at: trouble.holdsFrom,
        run: Effect.sync(() => {
          heldBack = true;
        }),
      });
    const fire = Effect.scoped(
      Effect.gen(function* () {
        alarm = null;
        yield* coordinator.alarm.begin;
        const plan = coordinator.alarm.plan(next);
        const run = coordinator.dispatch
          .run(Effect.succeed(false), pass)
          .pipe(Effect.andThen(plan));
        yield* Effect.all([Effect.ignore(run), Effect.ignore(plan)], { concurrency: "unbounded" });
      }),
    );
    const ordered = events.toSorted((one, other) => one.at - other.at);
    while (true) {
      const now = yield* passed;
      const event = Option.fromUndefinedOr(ordered[0]);
      const fires =
        alarm === null || heldBack ? Number.POSITIVE_INFINITY : Math.max(alarm - begun, now);
      const at = Math.min(fires, Option.isSome(event) ? event.value.at : Number.POSITIVE_INFINITY);
      if (at >= length) break;
      if (at > now) yield* clock.advance(at - now);
      if (fires <= at) yield* fire;
      else if (Option.isSome(event)) {
        ordered.shift();
        yield* event.value.run;
      }
    }
    return { passes, looks, started: work.map((each) => started.get(each)) };
  }).pipe(Effect.provideService(Clock.Clock, clock.clock));
