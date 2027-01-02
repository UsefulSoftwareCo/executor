export const scheduleRecoveryMilliseconds = 60_000;

export const quietPassMilliseconds = 60 * 60_000;

export const heldAlarmMilliseconds = 5_000;

export const cloudScheduleConcurrency = 32;

export const coordinatorCallMilliseconds = 10_000;

export const replacedWithinMilliseconds = 6 * 60_000;

export const repeatedHandOffMilliseconds = 15_000;

export const runHolderAwakeMilliseconds = 20_000;

export const cloudRunLease = { milliseconds: 45_000, renewMilliseconds: 10_000 } as const;
