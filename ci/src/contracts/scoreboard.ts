import { Effect, Schema } from "effect";
import {
  cloudDeployDuration,
  flakyTests,
  pullRequestVerdictDuration,
  releaseDuration,
  type DurationRequirement,
} from "./requirements.ts";

export const scoreboardSourceVersion = "executor-scoreboard-source/v1";

export const sourceKinds = [
  "gate-report",
  "gate-research-log",
  "deploy-record",
  "deploy-research-log",
  "forge-jobs",
  "release-record",
  "flake-event",
  "report-table",
] as const;
export const SourceKind = Schema.Literals(sourceKinds);
export type SourceKind = typeof SourceKind.Type;

export const Origin = Schema.Struct({
  file: Schema.String,
  row: Schema.optionalKey(Schema.String),
  imported: Schema.Literals(["no", "from-research-log", "from-report-table"]),
});
export type Origin = typeof Origin.Type;

export const StoredSource = Schema.Struct({
  schema: Schema.Literal(scoreboardSourceVersion),
  kind: SourceKind,
  id: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/u)),
  origin: Origin,
  ref: Schema.NullOr(Schema.String),
  addedAt: Schema.String,
  body: Schema.Unknown,
});
export type StoredSource = typeof StoredSource.Type;
export type RecordedSource = Omit<StoredSource, "body">;
export const StoredSourceJson = Schema.fromJsonString(StoredSource);

export const daysShown = 14;
const windowed: ReadonlySet<SourceKind> = new Set(["gate-report", "flake-event"]);

const daysBefore = (iso: string, days: number) =>
  new Date(Date.parse(iso) - days * 86_400_000).toISOString();

export const isShown = (source: Pick<StoredSource, "kind" | "addedAt">, generatedAt: string) =>
  !windowed.has(source.kind) || source.addedAt >= daysBefore(generatedAt, daysShown);

// external: GitHub numbers runs in order, and a later attempt keeps its run's number however late it runs.
const firstAttemptOf = (key: string) => /\/gate-report\/run-(\d+)-1-/u.exec(key)?.[1];

export const keysToPull = <E, R>(
  keys: ReadonlyArray<string>,
  addedAtOf: (key: string) => Effect.Effect<string, E, R>,
  now: string,
) =>
  Effect.gen(function* () {
    const reports = keys
      .flatMap((key) => {
        const run = firstAttemptOf(key);
        return run === undefined ? [] : [{ key, run: BigInt(run) }];
      })
      .toSorted((left, right) => (left.run < right.run ? -1 : left.run > right.run ? 1 : 0));
    const since = daysBefore(now, daysShown + 1);
    let first = 0;
    let end = reports.length;
    while (first < end) {
      const middle = Math.floor((first + end) / 2);
      if ((yield* addedAtOf(reports[middle]!.key)) < since) first = middle + 1;
      else end = middle;
    }
    return [
      ...keys.filter((key) => firstAttemptOf(key) === undefined),
      ...reports.slice(first).map(({ key }) => key),
    ];
  });

export const durationRequirements = [
  pullRequestVerdictDuration,
  cloudDeployDuration,
  releaseDuration,
] as const satisfies ReadonlyArray<DurationRequirement>;

export type ScoredRequirement = (typeof durationRequirements)[number];

export const DurationRequirementId = Schema.Literals([
  pullRequestVerdictDuration.id,
  cloudDeployDuration.id,
  releaseDuration.id,
]);
export type DurationRequirementId = typeof DurationRequirementId.Type;

export const releaseSurfaces = [
  "GitHub Release with every archive and installer",
  "npm launcher",
  "Homebrew formula",
  "desktop update feed",
  "self-host image tags",
  "install commands in the docs",
] as const;

export const Link = Schema.Struct({ label: Schema.String, url: Schema.String });
export type Link = typeof Link.Type;

export const Step = Schema.Struct({
  name: Schema.String,
  startSeconds: Schema.NullOr(Schema.Number),
  seconds: Schema.Number,
  within: Schema.NullOr(Schema.String),
});
export type Step = typeof Step.Type;

export const Setting = Schema.Literals(["real", "rehearsal", "experiment"]);
export type Setting = typeof Setting.Type;

export const Candidate = Schema.Struct({
  requirement: DurationRequirementId,
  run: Schema.String,
  title: Schema.String,
  setting: Setting,
  where: Schema.String,
  startedAt: Schema.String,
  seconds: Schema.Number,
  steps: Schema.Array(Step),
  links: Schema.Array(Link),
  commit: Schema.NullOr(Schema.String),
  origin: Origin,
  clockGap: Schema.NullOr(Schema.String),
  invalid: Schema.NullOr(Schema.String),
});
export type Candidate = typeof Candidate.Type;

export const Sample = Schema.Struct({
  ...Candidate.fields,
  excluded: Schema.NullOr(Schema.String),
  alsoFrom: Schema.Array(Origin),
});
export type Sample = typeof Sample.Type;

export const Outcome = Schema.Literals(["passed", "failed"]);
export type Outcome = typeof Outcome.Type;

export const Observation = Schema.Struct({
  check: Schema.String,
  input: Schema.String,
  outcome: Outcome,
  at: Schema.String,
  run: Link,
  setting: Setting,
  detail: Schema.NullOr(Schema.String),
  origin: Origin,
});
export type Observation = typeof Observation.Type;

export const FlakyEvent = Schema.Struct({
  check: Schema.String,
  input: Schema.String,
  first: Observation,
  second: Observation,
  foundBy: Schema.Literals(["compared-runs", "flake-watch"]),
  counted: Schema.Boolean,
  why: Schema.String,
});
export type FlakyEvent = typeof FlakyEvent.Type;

export const Attempt = Schema.Struct({
  measure: Schema.Literals(["main-first-attempt-green", "release-first-attempt"]),
  subject: Schema.String,
  at: Schema.String,
  firstAttempt: Schema.Boolean,
  setting: Setting,
  detail: Schema.String,
  run: Link,
  origin: Origin,
});
export type Attempt = typeof Attempt.Type;

export const runOutcomeKinds = [
  "no verdict",
  "proof not stored",
  "evidence not downloaded",
  "Cloud worker died",
] as const;
export const RunOutcome = Schema.Struct({
  kind: Schema.Literals(runOutcomeKinds),
  cause: Schema.String,
  at: Schema.String,
  run: Link,
  setting: Setting,
  detail: Schema.String,
  origin: Origin,
});
export type RunOutcome = typeof RunOutcome.Type;

export const runOutcomeCounts = (outcomes: ReadonlyArray<RunOutcome>) =>
  runOutcomeKinds.map((kind) => {
    const mine = outcomes.filter((outcome) => outcome.kind === kind);
    const causes = [...new Set(mine.map((outcome) => outcome.cause))].toSorted();
    return {
      kind,
      runs: new Set(mine.map((outcome) => outcome.run.url)).size,
      causes: causes.map((cause) => {
        const these = mine.filter((outcome) => outcome.cause === cause);
        return {
          cause,
          runs: new Set(these.map((outcome) => outcome.run.url)).size,
          outcomes: these,
        };
      }),
    };
  });

export const Summary = Schema.Struct({
  runs: Schema.Int,
  from: Schema.String,
  to: Schema.String,
  typicalSeconds: Schema.Number,
  slowDaySeconds: Schema.NullOr(Schema.Number),
  slowestSeconds: Schema.Number,
  fastestSeconds: Schema.Number,
  overLimit: Schema.Int,
});
export type Summary = typeof Summary.Type;

export const minimumRunsForSlowDay = 10;
export const minimumRunsPerDayForTrend = 5;
export const minimumDaysForTrend = 2;

export const percentile = (values: ReadonlyArray<number>, fraction: number) => {
  const sorted = values.toSorted((left, right) => left - right);
  if (sorted.length === 0) return Number.NaN;
  const position = (sorted.length - 1) * fraction;
  const below = Math.floor(position);
  const above = Math.ceil(position);
  return sorted[below]! + (sorted[above]! - sorted[below]!) * (position - below);
};

const durationRequirementOf = (id: DurationRequirementId) =>
  durationRequirements.find((requirement) => requirement.id === id)!;

const completeness = (candidate: Candidate) =>
  (candidate.clockGap === null ? 2 : 0) + (candidate.steps.length > 0 ? 1 : 0);

export const samplesOf = (candidates: ReadonlyArray<Candidate>): ReadonlyArray<Sample> => {
  const byRun = new Map<string, Array<Candidate>>();
  for (const candidate of candidates) {
    const key = `${candidate.requirement} ${candidate.run}`;
    byRun.set(key, [...(byRun.get(key) ?? []), candidate]);
  }
  const merged = [...byRun.values()].map((same) => {
    const best = same.toSorted((left, right) => completeness(right) - completeness(left))[0]!;
    return {
      best,
      alsoFrom: same.filter((candidate) => candidate !== best).map((candidate) => candidate.origin),
    };
  });
  const realRequirements = new Set(
    merged
      .filter(({ best }) => best.setting === "real" && best.invalid === null)
      .map(({ best }) => best.requirement),
  );
  return merged
    .map(({ best, alsoFrom }) => ({
      ...best,
      alsoFrom,
      excluded:
        best.invalid ??
        (best.setting === "experiment"
          ? "a trial of another way to run it, not the pipeline as built"
          : best.setting === "rehearsal" && realRequirements.has(best.requirement)
            ? "a rehearsal, and real runs now exist"
            : null),
    }))
    .toSorted((left, right) => left.startedAt.localeCompare(right.startedAt));
};

export const summaryOf = (
  requirement: DurationRequirementId,
  samples: ReadonlyArray<Sample>,
): Summary | undefined => {
  const counted = samples.filter(
    (sample) => sample.requirement === requirement && sample.excluded === null,
  );
  if (counted.length === 0) return undefined;
  const seconds = counted.map((sample) => sample.seconds);
  const limit = durationRequirementOf(requirement).maxMinutes * 60;
  return {
    runs: counted.length,
    from: counted[0]!.startedAt,
    to: counted.at(-1)!.startedAt,
    typicalSeconds: percentile(seconds, 0.5),
    slowDaySeconds: counted.length >= minimumRunsForSlowDay ? percentile(seconds, 0.9) : null,
    slowestSeconds: Math.max(...seconds),
    fastestSeconds: Math.min(...seconds),
    overLimit: seconds.filter((value) => value >= limit).length,
  };
};

export const typicalAndSlowest = (
  requirement: DurationRequirementId,
  samples: ReadonlyArray<Sample>,
) => {
  const counted = samples
    .filter((sample) => sample.requirement === requirement && sample.excluded === null)
    .toSorted((left, right) => left.seconds - right.seconds || left.run.localeCompare(right.run));
  if (counted.length === 0) return undefined;
  return {
    typical: counted[Math.floor((counted.length - 1) / 2)]!,
    slowest: counted.at(-1)!,
    slowestWithSteps: counted.findLast((sample) => sample.steps.length > 0),
  };
};

export const trendOf = (requirement: DurationRequirementId, samples: ReadonlyArray<Sample>) => {
  const byDay = new Map<string, Array<number>>();
  for (const sample of samples)
    if (sample.requirement === requirement && sample.excluded === null) {
      const day = sample.startedAt.slice(0, 10);
      byDay.set(day, [...(byDay.get(day) ?? []), sample.seconds]);
    }
  const days = [...byDay.entries()]
    .filter(([, values]) => values.length >= minimumRunsPerDayForTrend)
    .map(([day, values]) => ({
      day,
      runs: values.length,
      typicalSeconds: percentile(values, 0.5),
    }))
    .toSorted((left, right) => left.day.localeCompare(right.day));
  return days.length >= minimumDaysForTrend ? days : undefined;
};

const groupedBy = (
  observations: ReadonlyArray<Observation>,
  key: (observation: Observation) => string,
) => {
  const groups = new Map<string, Array<Observation>>();
  for (const observation of observations) {
    const group = groups.get(key(observation));
    if (group === undefined) groups.set(key(observation), [observation]);
    else group.push(observation);
  }
  return groups.values();
};

const sameCheckAndInput = function* (observations: ReadonlyArray<Observation>) {
  for (const sameInput of groupedBy(observations, (observation) => observation.input))
    if (sameInput.length > 1) yield* groupedBy(sameInput, (observation) => observation.check);
};

export const flakyEventsOf = (
  observations: ReadonlyArray<Observation>,
  watched: ReadonlyArray<FlakyEvent>,
): ReadonlyArray<FlakyEvent> => {
  const compared: Array<FlakyEvent> = [];
  for (const group of sameCheckAndInput(observations)) {
    const ordered = group.toSorted(
      (left, right) => left.at.localeCompare(right.at) || left.run.url.localeCompare(right.run.url),
    );
    for (const [index, second] of ordered.slice(1).entries()) {
      const first = ordered[index]!;
      if (first.outcome === second.outcome || first.run.url === second.run.url) continue;
      compared.push(eventOf(first, second, "compared-runs"));
    }
  }
  const seen = new Set(compared.map((event) => `${event.first.run.url} ${event.second.run.url}`));
  const fromWatch = watched.filter(
    (event) => !seen.has(`${event.first.run.url} ${event.second.run.url}`),
  );
  return [...compared, ...fromWatch].toSorted((left, right) =>
    left.second.at.localeCompare(right.second.at),
  );
};

export const eventOf = (
  first: Observation,
  second: Observation,
  foundBy: FlakyEvent["foundBy"],
): FlakyEvent => {
  const rehearsal = first.setting !== "real" && second.setting !== "real";
  const mixed = !rehearsal && first.setting !== second.setting;
  return {
    check: first.check,
    input: first.input,
    first,
    second,
    foundBy,
    counted: !rehearsal,
    why: rehearsal
      ? "Both results came from rehearsal runs on a work branch, so it is listed but not counted."
      : `The same inputs gave ${first.outcome} and then ${second.outcome}: ${flakyTests.countedEvent}${mixed ? ` One of the two runs (${(first.setting === "real" ? second : first).run.label}) was a rehearsal on a work branch; it ran the same gate on the same inputs, so the event counts.` : ""}`,
  };
};

export const repeatedInputsOf = (observations: ReadonlyArray<Observation>) => {
  let repeated = 0;
  for (const group of sameCheckAndInput(observations))
    if (group.some((observation) => observation.run.url !== group[0]!.run.url)) repeated += 1;
  return repeated;
};

export const firstAttemptShareOf = (
  measure: Attempt["measure"],
  attempts: ReadonlyArray<Attempt>,
) => {
  const own = attempts.filter((attempt) => attempt.measure === measure);
  const real = own.filter((attempt) => attempt.setting === "real");
  const counted = real.length > 0 ? real : own;
  return {
    setting: real.length > 0 ? ("real" as const) : ("rehearsal" as const),
    total: counted.length,
    firstAttempt: counted.filter((attempt) => attempt.firstAttempt).length,
    attempts: counted,
  };
};
