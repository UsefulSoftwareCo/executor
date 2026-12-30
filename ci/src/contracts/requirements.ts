type MeasuredPeriod = {
  readonly from: string;
  readonly to: string;
  readonly sampleSize: number;
};

export type DurationRequirement = {
  readonly kind: "duration";
  readonly id: string;
  readonly statement: string;
  readonly setBy: string;
  readonly setOn: string;
  readonly clock: { readonly starts: string; readonly stops: string };
  readonly maxMinutes: number;
  readonly replacedProcessBaseline: MeasuredPeriod & {
    readonly p50Minutes: number;
    readonly p90Minutes: number;
    readonly maxMinutes: number;
    readonly minMinutes: number;
  };
};

export type ZeroEventsRequirement = {
  readonly kind: "zero-events";
  readonly id: string;
  readonly statement: string;
  readonly setBy: string;
  readonly setOn: string;
  readonly countedEvent: string;
  readonly replacedProcessBaseline: MeasuredPeriod & { readonly events: number };
};

export type Requirement = DurationRequirement | ZeroEventsRequirement;

export const releaseDuration = {
  kind: "duration",
  id: "release-duration",
  statement: "A release reaches every platform in under 15 minutes.",
  setBy: "the owner",
  setOn: "2026-11-25",
  clock: {
    starts: "The release is triggered.",
    stops:
      "The last public surface serves the new version: the GitHub Release with every CLI archive and desktop installer, the npm launcher, the Homebrew formula, the desktop update feed, the self-host image tags, and the install commands in the docs.",
  },
  maxMinutes: 15,
  replacedProcessBaseline: {
    from: "2026-10-26",
    to: "2026-11-25",
    sampleSize: 47,
    p50Minutes: 24.9,
    p90Minutes: 46.8,
    maxMinutes: 120.9,
    minMinutes: 19.6,
  },
} as const satisfies DurationRequirement;

export const cloudDeployDuration = {
  kind: "duration",
  id: "cloud-deploy-duration",
  statement: "A merge to main is live on Cloud in under 2 minutes.",
  setBy: "the owner",
  setOn: "2026-11-25",
  clock: {
    starts: "The commit lands on main.",
    stops:
      "A probe from outside sees production serving that commit, or a later one that contains it.",
  },
  maxMinutes: 2,
  replacedProcessBaseline: {
    from: "2026-11-19",
    to: "2026-11-25",
    sampleSize: 70,
    p50Minutes: 2.5,
    p90Minutes: 6.3,
    maxMinutes: 16.8,
    minMinutes: 2.0,
  },
} as const satisfies DurationRequirement;

export const flakyTests = {
  kind: "zero-events",
  id: "flaky-tests",
  statement: "Tests are never flaky.",
  setBy: "the owner",
  setOn: "2026-11-25",
  countedEvent:
    "The same commit produces two different results for the same check: a failure followed by a pass on a re-run, or any disagreement between repeated runs.",
  replacedProcessBaseline: {
    from: "2026-11-16",
    to: "2026-11-25",
    sampleSize: 3619,
    events: 177,
  },
} as const satisfies ZeroEventsRequirement;

export const pullRequestVerdictDuration = {
  kind: "duration",
  id: "pull-request-verdict-duration",
  statement: "A pull request gets its verdict in under 5 minutes.",
  setBy: "the owner",
  setOn: "2026-11-25",
  clock: {
    starts: "A commit is pushed to a pull request.",
    stops:
      "The gate reports its verdict on that commit, with every check, test and journey the change needs included.",
  },
  maxMinutes: 5,
  replacedProcessBaseline: {
    from: "2026-11-16",
    to: "2026-11-25",
    sampleSize: 692,
    p50Minutes: 10.5,
    p90Minutes: 36.7,
    maxMinutes: 86.1,
    minMinutes: 0.5,
  },
} as const satisfies DurationRequirement;

export const requirements: ReadonlyArray<Requirement> = [
  releaseDuration,
  cloudDeployDuration,
  flakyTests,
  pullRequestVerdictDuration,
];

export type WatchedMeasure = {
  readonly id: string;
  readonly statement: string;
  readonly replacedProcessBaseline: MeasuredPeriod & { readonly value: string };
};

export const measuresWatchedWithoutATarget: ReadonlyArray<WatchedMeasure> = [
  {
    id: "main-first-attempt-green",
    statement: "Share of commits on main whose checks pass on the first attempt.",
    replacedProcessBaseline: {
      from: "2026-11-16",
      to: "2026-11-25",
      sampleSize: 119,
      value: "76% (29 of 119 were red on the first attempt; 13 of those passed on a re-run)",
    },
  },
  {
    id: "release-first-attempt",
    statement: "Share of releases published by one attempt with no re-run and no manual action.",
    replacedProcessBaseline: {
      from: "2026-10-26",
      to: "2026-11-25",
      sampleSize: 47,
      value: "77% (36 of 47)",
    },
  },
];
