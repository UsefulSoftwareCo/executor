import { DateTime, Duration, Effect, Option, Schema } from "effect";
import type { Interval } from "./google-api.ts";
import { settings } from "./settings.ts";

export class SettingInvalid extends Schema.TaggedError<SettingInvalid>()("SettingInvalid", {
  message: Schema.String,
}) {}

const invalid = (name: string, text: string) =>
  new SettingInvalid({ message: `The setting ${name} (${JSON.stringify(text)}) is not valid` });

const duration = (name: string, text: string) =>
  Option.match(Duration.fromInput(text as Duration.Input), {
    onNone: () => Effect.fail(invalid(name, text)),
    onSome: (value) => Effect.succeed(Duration.toMillis(value)),
  });

const positive = (name: string, text: string) => {
  const value = Number(text);
  return Number.isInteger(value) && value > 0
    ? Effect.succeed(value)
    : Effect.fail(invalid(name, text));
};

const hours = (text: string) => {
  const match = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/u.exec(text);
  if (match === null) return Effect.fail(invalid("WORKING_HOURS", text));
  const [from, to] = [
    Number(match[1]) * 60 + Number(match[2]),
    Number(match[3]) * 60 + Number(match[4]),
  ];
  return from < to && to <= 24 * 60
    ? Effect.succeed({ from, to })
    : Effect.fail(invalid("WORKING_HOURS", text));
};

export const rules = Effect.gen(function* () {
  const read = (setting: Effect.Effect<string, unknown>) => setting.pipe(Effect.orDie);
  const timeZone = yield* read(settings.TIME_ZONE);
  const zone = yield* Option.match(DateTime.zoneMakeNamed(timeZone), {
    onNone: () => Effect.fail(invalid("TIME_ZONE", timeZone)),
    onSome: Effect.succeed,
  });
  return {
    owner: yield* read(settings.OWNER_NAME),
    timeZone,
    zone,
    working: yield* hours(yield* read(settings.WORKING_HOURS)),
    slotMillis: (yield* positive("SLOT_MINUTES", yield* read(settings.SLOT_MINUTES))) * 60_000,
    daysAhead: yield* positive("DAYS_AHEAD", yield* read(settings.DAYS_AHEAD)),
    noticeMillis: yield* duration("MIN_NOTICE", yield* read(settings.MIN_NOTICE)),
    leadMillis: yield* duration("REMINDER_LEAD", yield* read(settings.REMINDER_LEAD)),
  };
});

export type Rules = Effect.Success<typeof rules>;

export const window = (rules: Rules, now: number): Interval => ({
  start: now + rules.noticeMillis,
  end: now + rules.daysAhead * 86_400_000,
});

const overlaps = (a: Interval, b: Interval) => a.start < b.end && b.start < a.end;

export const freeSlots = (
  rules: Rules,
  now: number,
  busy: ReadonlyArray<Interval>,
): ReadonlyArray<Interval> => {
  const range = window(rules, now);
  const today = DateTime.startOf(DateTime.makeZonedUnsafe(now, { timeZone: rules.zone }), "day");
  const slots: Array<Interval> = [];
  for (let day = 0; day <= rules.daysAhead; day++) {
    const midnight = DateTime.toEpochMillis(DateTime.add(today, { days: day }));
    for (
      let start = midnight + rules.working.from * 60_000;
      start + rules.slotMillis <= midnight + rules.working.to * 60_000;
      start += rules.slotMillis
    ) {
      const slot = { start, end: start + rules.slotMillis };
      if (slot.start < range.start || slot.end > range.end) continue;
      if (busy.some((taken) => overlaps(taken, slot))) continue;
      slots.push(slot);
    }
  }
  return slots;
};
