const RETRY_MS = 15_000;
const RETRY_CEILING_MS = 600_000;
const LATE_MS = 3_600_000;
const LATE_FAILURES = 6;

export const removalRetryMs = (failures: number): number =>
  Math.min(RETRY_MS * 2 ** (failures - 1), RETRY_CEILING_MS);

export const removalIsLate = (
  removal: { readonly failures: number; readonly since: number },
  now: number,
): boolean => removal.failures >= LATE_FAILURES || now - removal.since >= LATE_MS;
