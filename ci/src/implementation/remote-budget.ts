const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;

const amount = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

export const dollarsLeft = (limits: unknown): number | undefined => {
  const answer = record(limits);
  const hours = amount(record(answer?.planIncluded)?.vmHoursRemaining);
  const price = amount(record(answer?.overagePrices)?.vmHourDollars);
  const wallet = amount(record(answer?.wallet)?.balanceDollars);
  if (hours === undefined || price === undefined || wallet === undefined || hours < 0 || price <= 0)
    return undefined;
  return hours * price + wallet;
};

export type Reading = { readonly at: number; readonly dollars: number | undefined };

export const unreadLimitMs = 15 * 60_000;

export const stopReason = (
  readings: ReadonlyArray<Reading>,
  minimum: number,
  phase: "before" | "during",
): string | undefined => {
  const last = readings.at(-1);
  if (last?.dollars !== undefined)
    return last.dollars > minimum
      ? undefined
      : "the paid machine time is used up to the minimum that always stays";
  if (last === undefined || phase === "before")
    return "the account's remaining machine time could not be read";
  const known = readings.findLast((reading) => reading.dollars !== undefined);
  return known !== undefined && last.at - known.at < unreadLimitMs
    ? undefined
    : "the account's remaining machine time could not be read for 15 minutes";
};

const repeatable = new Set([
  "apps-next:test",
  "apps:build",
  "check",
  "docs:build",
  "docs:validate",
  "features",
  "features:check",
  "format:check",
  "journeys",
  "journeys:build",
  "lint",
  "marketing:build",
  "surface",
  "surface:check",
  "telemetry:build",
  "test",
  "test:hosted",
  "tests",
  "tests:check",
  "typecheck",
  "viewer:build",
  "web:build",
]);

const repeatableEnv = new Set([
  "JOURNEY_ONLY",
  "LAB_EXPLORE_SCALE",
  "LAB_EXPLORE_SEED",
  "LAB_PROPERTY_MODE",
  "LAB_SEED",
]);

const pointsElsewhere = (word: string) =>
  /(^|[=:,\s])[/~]/u.test(word) || /(^|[/=:,\s])\.\.(\/|$)/u.test(word) || word.includes("://");

export const staysInside = (path: string): boolean => {
  const parts = path.split("/").filter((part) => part !== "" && part !== ".");
  return (
    !path.startsWith("/") && parts.length > 0 && !parts.includes("..") && !parts.includes(".git")
  );
};

export const runsHere = (
  command: ReadonlyArray<string>,
  env: ReadonlyArray<string>,
  out: string,
): string | undefined => {
  if (command[0] !== "bun" || command[1] !== "run" || !repeatable.has(command[2] ?? ""))
    return "only this repository's own suites run here by themselves, and this command was written for a machine that is thrown away";
  const place = command
    .slice(3)
    .find((word) => pointsElsewhere(word === out ? "" : word.replace(`=${out}`, "=")));
  if (place !== undefined) return `${place} points outside the clean copy it would run in`;
  const setting = env.find(
    (pair) =>
      !repeatableEnv.has(pair.slice(0, pair.indexOf("="))) ||
      pointsElsewhere(pair.slice(pair.indexOf("=") + 1)),
  );
  return setting === undefined
    ? undefined
    : `--env ${setting.slice(0, setting.indexOf("="))} is a setting for a machine that is thrown away`;
};
