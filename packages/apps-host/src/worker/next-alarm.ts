type Time = number | null;

const ALARM_MARGIN_MS = 5;

export interface AlarmTimes {
  readonly now: number;
  readonly startsWait: number;
  readonly unansweredUntil: Time;
  readonly databaseFull: boolean;
  readonly wake: Time;
  readonly events: Time;
  readonly outbox: Time;
  readonly heldUntil: Time;
  readonly recheck: Time;
  readonly delivery: Time;
}

export const stillWaiting = (until: Time, now: number): boolean =>
  until !== null && until > now + ALARM_MARGIN_MS;

export const nextAlarm = (times: AlarmTimes): Time => {
  const { unansweredUntil: askAgain, databaseFull, now, startsWait } = times;
  const starts =
    askAgain !== null && (databaseFull || stillWaiting(askAgain, now))
      ? [askAgain]
      : databaseFull
        ? []
        : [times.wake, times.events, times.outbox, times.heldUntil];
  const possible = starts.map((at) =>
    at === null || startsWait === 0 ? at : Math.max(at, now + startsWait),
  );
  const set = [...possible, times.recheck, times.delivery].filter(
    (at): at is number => at !== null,
  );
  return set.length === 0 ? null : Math.min(...set);
};

export const checkedAgainAt = (deadline: number, now: number, every: number): number =>
  deadline > now ? deadline : now + every;
