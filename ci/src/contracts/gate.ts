import { Schema } from "effect";

export const gateReportVersion = "executor-gate/v1";
export const knownResultVersion = "executor-gate-known/v1";

export const StepId = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,39}$/u)).pipe(
  Schema.brand("StepId"),
);
export type StepId = typeof StepId.Type;

export const MachineGroup = Schema.Literals(["checks", "tests", "hosted", "journeys", "admission"]);
export type MachineGroup = typeof MachineGroup.Type;

export type StepDefinition = {
  readonly id: StepId;
  readonly title: string;
  readonly group: MachineGroup;
  readonly run: string;
  readonly reproduce: string;
  readonly needs: ReadonlyArray<StepId>;
  readonly fineInputs: FineInputs;
  readonly suiteResults?: string;
};

export type FineInputs =
  | { readonly kind: "tree" }
  | { readonly kind: "paths"; readonly paths: ReadonlyArray<string> }
  | {
      readonly kind: "workspaces";
      readonly roots: ReadonlyArray<string>;
      readonly paths: ReadonlyArray<string>;
    };

export const GitObject = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/u));

export const Milliseconds = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0));

export const KnownOutcome = Schema.Literals(["passed", "failed"]);
export type KnownOutcome = typeof KnownOutcome.Type;

export const StepOutcome = Schema.Literals(["passed", "failed", "reused", "not-run"]);
export type StepOutcome = typeof StepOutcome.Type;

export const StepInputs = Schema.Struct({
  key: Schema.String,
  fineKey: Schema.String,
  fineWouldReuse: Schema.Boolean,
});
export type StepInputs = typeof StepInputs.Type;

export const NetworkAttempt = Schema.Struct({
  via: Schema.Literals(["dns", "tcp"]),
  target: Schema.String,
  process: Schema.String,
  pid: Schema.NullOr(Schema.Int),
  ancestry: Schema.Array(Schema.String),
});

export const NetworkRecord = Schema.Struct({
  mode: Schema.Literals(["isolated", "present"]),
  how: Schema.String,
  attempts: Schema.Array(NetworkAttempt),
});
export type NetworkRecord = typeof NetworkRecord.Type;

export const StepResult = Schema.Struct({
  id: StepId,
  title: Schema.String,
  group: MachineGroup,
  outcome: StepOutcome,
  reusedOutcome: Schema.optionalKey(KnownOutcome),
  startedAtMs: Milliseconds,
  durationMs: Milliseconds,
  inputs: StepInputs,
  reusedFrom: Schema.optionalKey(
    Schema.Struct({
      commit: Schema.String,
      runUrl: Schema.optionalKey(Schema.String),
      recordedAt: Schema.String,
      durationMs: Milliseconds,
    }),
  ),
  reproduce: Schema.String,
  log: Schema.optionalKey(Schema.String),
  tail: Schema.optionalKey(Schema.String),
  next: Schema.optionalKey(Schema.String),
  blocking: Schema.optionalKey(Schema.Boolean),
  network: Schema.optionalKey(NetworkRecord),
});
export type StepResult = typeof StepResult.Type;

export const TestFailure = Schema.Struct({
  file: Schema.String,
  name: Schema.String,
  errors: Schema.Array(Schema.String),
  replay: Schema.String,
  change: Schema.optionalKey(Schema.String),
});
export type TestFailure = typeof TestFailure.Type;

export const TestFileSummary = Schema.Struct({
  file: Schema.String,
  tests: Schema.Int,
  passed: Schema.Int,
  failed: Schema.Int,
  durationMs: Milliseconds,
});

export const TestSummary = Schema.Struct({
  seed: Schema.Int,
  timeZone: Schema.String,
  locale: Schema.String,
  passed: Schema.Int,
  failed: Schema.Int,
  breaches: Schema.Array(Schema.String),
  unhandledErrors: Schema.Array(Schema.String),
  files: Schema.Array(TestFileSummary),
  failures: Schema.Array(TestFailure),
  replay: Schema.String,
});
export type TestSummary = typeof TestSummary.Type;

export const KnownResult = Schema.Struct({
  schema: Schema.Literal(knownResultVersion),
  step: StepId,
  key: Schema.String,
  outcome: KnownOutcome,
  durationMs: Milliseconds,
  commit: Schema.String,
  runUrl: Schema.optionalKey(Schema.String),
  recordedAt: Schema.String,
  failure: Schema.optionalKey(Schema.String),
  tests: Schema.optionalKey(TestSummary),
});
export type KnownResult = typeof KnownResult.Type;
export const KnownResultJson = Schema.fromJsonString(KnownResult);

export const TimelineStep = Schema.Struct({
  name: Schema.String,
  startedAt: Schema.NullOr(Schema.String),
  completedAt: Schema.NullOr(Schema.String),
  conclusion: Schema.NullOr(Schema.String),
});

export const TimelineJob = Schema.Struct({
  id: Schema.optionalKey(Schema.Number),
  name: Schema.String,
  runner: Schema.NullOr(Schema.String),
  createdAt: Schema.NullOr(Schema.String),
  startedAt: Schema.NullOr(Schema.String),
  completedAt: Schema.NullOr(Schema.String),
  conclusion: Schema.NullOr(Schema.String),
  steps: Schema.Array(TimelineStep),
});

export const Timeline = Schema.Struct({
  runCreatedAt: Schema.String,
  headCommitAt: Schema.NullOr(Schema.String),
  pushedAt: Schema.optionalKey(Schema.String),
  verdictPostedAt: Schema.optionalKey(Schema.String),
  clock: Schema.optionalKey(
    Schema.Struct({
      attempt: Schema.Int,
      startedAt: Schema.String,
      from: Schema.Literals(["push", "re-run"]),
    }),
  ),
  readAt: Schema.String,
  jobs: Schema.Array(TimelineJob),
});
export type Timeline = typeof Timeline.Type;

export const gatePlanVersion = "executor-gate-plan/v1";

export const RunKind = Schema.Literals([
  "pull-request",
  "rehearsal",
  "mainline",
  "branch",
  "scheduled",
  "local",
]);

export const PlannedJourney = Schema.Struct({
  id: Schema.String,
  feature: Schema.String,
  surface: Schema.String,
  file: Schema.String,
  because: Schema.Array(Schema.String),
  expectedChanged: Schema.Array(Schema.String),
  newRecordings: Schema.Array(Schema.String),
  harnessChanged: Schema.Boolean,
});
export type PlannedJourney = typeof PlannedJourney.Type;

export const JourneyShard = Schema.Struct({
  index: Schema.Int,
  pool: Schema.optionalKey(Schema.Literals(["local", "cloud", "self-host", "desktop"])),
  workers: Schema.optionalKey(Schema.Int),
  journeys: Schema.Array(Schema.String),
  files: Schema.Array(Schema.String),
  estimatedMs: Milliseconds,
});
export type JourneyShard = typeof JourneyShard.Type;

export const AdmissionKind = Schema.Literals(["tests", "hosted", "journeys"]);
export type AdmissionKind = typeof AdmissionKind.Type;

export const AdmissionUnit = Schema.Struct({
  kind: AdmissionKind,
  file: Schema.String,
  key: Schema.String,
  cell: Schema.Int,
  part: Schema.Int,
  runs: Schema.Int,
  estimatedMs: Milliseconds,
  budgetMs: Schema.optionalKey(Milliseconds),
  memoryNote: Schema.optionalKey(Schema.String),
  runsAtOnce: Schema.optionalKey(Schema.Int),
  cacheKey: Schema.String,
  journeys: Schema.optionalKey(
    Schema.Array(Schema.Struct({ journey: Schema.String, key: Schema.String })),
  ),
});
export type AdmissionUnit = typeof AdmissionUnit.Type;

export const AdmissionUnitOutcome = Schema.Literals(["passed", "failed", "unfinishable"]);
export type AdmissionUnitOutcome = typeof AdmissionUnitOutcome.Type;

export const AdmissionPasses = Schema.Struct({ earned: Schema.Int, required: Schema.Int });
export type AdmissionPasses = typeof AdmissionPasses.Type;

export const AdmissionFilePlan = Schema.Struct({
  kind: AdmissionKind,
  file: Schema.String,
  journey: Schema.optionalKey(Schema.String),
  key: Schema.String,
  units: Schema.Int,
  done: Schema.Int,
  failed: Schema.Array(Schema.String),
  unfinishable: Schema.Array(
    Schema.Struct({
      cell: Schema.Int,
      runningMs: Milliseconds,
      member: Schema.optionalKey(Schema.String),
    }),
  ),
  state: Schema.Literals(["reused", "failed", "unfinishable", "pending"]),
  passes: Schema.optionalKey(AdmissionPasses),
  owed: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        cell: Schema.Int,
        passes: Schema.Int,
        member: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
});
export type AdmissionFilePlan = typeof AdmissionFilePlan.Type;

export const AdmissionUnitResult = Schema.Struct({
  kind: AdmissionKind,
  file: Schema.String,
  key: Schema.String,
  cacheKey: Schema.String,
  plannedRuns: Schema.Int,
  cell: Schema.Int,
  part: Schema.Int,
  outcome: AdmissionUnitOutcome,
  runs: Schema.Int,
  runningMs: Schema.optionalKey(Milliseconds),
  failedRuns: Schema.Int,
  durationMs: Milliseconds,
  commit: Schema.String,
  runUrl: Schema.optionalKey(Schema.String),
  recordedAt: Schema.String,
  failure: Schema.optionalKey(Schema.String),
  memory: Schema.optionalKey(
    Schema.Struct({
      machineMb: Schema.Number,
      shareMb: Schema.Number,
      runsAtOnce: Schema.Int,
      lowestAvailableMb: Schema.optionalKey(Schema.Number),
    }),
  ),
  starts: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        totalMs: Milliseconds,
        waitedMs: Milliseconds,
        cut: Schema.Boolean,
        phases: Schema.Record(Schema.String, Schema.Number),
      }),
    ),
  ),
  journeys: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        journey: Schema.String,
        key: Schema.String,
        runs: Schema.Int,
        failedRuns: Schema.Int,
        longestMs: Milliseconds,
      }),
    ),
  ),
});
export type AdmissionUnitResult = typeof AdmissionUnitResult.Type;
export const AdmissionUnitResultJson = Schema.fromJsonString(AdmissionUnitResult);

export const AdmissionResult = Schema.Struct({
  kind: AdmissionKind,
  file: Schema.String,
  journey: Schema.optionalKey(Schema.String),
  key: Schema.String,
  state: Schema.Literals([
    "reused",
    "admitted",
    "failed",
    "unfinishable",
    "awaits-owner",
    "pending",
  ]),
  units: Schema.Int,
  done: Schema.Int,
  ranHere: Schema.Int,
  runningLater: Schema.Int,
  failedRuns: Schema.Int,
  slowestUnitMs: Schema.optionalKey(Milliseconds),
  passes: Schema.optionalKey(AdmissionPasses),
  reproduce: Schema.String,
  detail: Schema.optionalKey(Schema.String),
});
export type AdmissionResult = typeof AdmissionResult.Type;

export const JourneySide = Schema.Literals(["after", "before"]);
export type JourneySide = typeof JourneySide.Type;

export const GatePlan = Schema.Struct({
  schema: Schema.Literal(gatePlanVersion),
  commits: Schema.Struct({ head: GitObject, base: GitObject, tested: GitObject }),
  kind: RunKind,
  changedFiles: Schema.Array(Schema.String),
  workspaces: Schema.optionalKey(
    Schema.Array(Schema.Struct({ dir: Schema.String, closure: Schema.Array(Schema.String) })),
  ),
  proofCode: Schema.Struct({ touched: Schema.Boolean, paths: Schema.Array(Schema.String) }),
  hosted: Schema.Struct({ planned: Schema.Boolean, because: Schema.Array(Schema.String) }),
  journeys: Schema.Struct({
    considered: Schema.Int,
    sharedReasons: Schema.Array(Schema.String),
    planned: Schema.Array(PlannedJourney),
    notAffected: Schema.Array(Schema.String),
    shards: Schema.Array(JourneyShard),
    sides: Schema.Array(JourneySide),
    unattributedContract: Schema.Array(Schema.String),
    harnessKey: Schema.optionalKey(Schema.String),
    overlays: Schema.Array(GitObject),
  }),
  admission: Schema.Array(AdmissionFilePlan),
  admissionUnits: Schema.Struct({
    now: Schema.Array(AdmissionUnit),
    later: Schema.Array(AdmissionUnit),
    deferred: Schema.Int,
  }),
  admissionBudget: Schema.Struct({
    units: Schema.Int,
    variable: Schema.String,
    set: Schema.Boolean,
    sample: Schema.optionalKey(Schema.Boolean),
  }),
});
export type GatePlan = typeof GatePlan.Type;
export const GatePlanJson = Schema.fromJsonString(GatePlan);

export const JourneyOutcome = Schema.Struct({
  journey: Schema.String,
  file: Schema.String,
  status: Schema.Literals(["passed", "failed", "not-run"]),
  durationMs: Milliseconds,
  checkpoints: Schema.Array(Schema.String),
  failedAt: Schema.optionalKey(Schema.String),
  detail: Schema.optionalKey(Schema.String),
});
export type JourneyOutcome = typeof JourneyOutcome.Type;

export const ProductDeath = Schema.Struct({
  worker: Schema.String,
  at: Schema.String,
  reason: Schema.String,
  running: Schema.Array(Schema.String),
  cause: Schema.String,
});
export type ProductDeath = typeof ProductDeath.Type;

export const JourneySideRun = Schema.Struct({
  side: JourneySide,
  shard: Schema.Int,
  commit: GitObject,
  files: Schema.Array(Schema.String),
  seed: Schema.optionalKey(Schema.Int),
  isolation: Schema.String,
  buildMs: Milliseconds,
  runMs: Milliseconds,
  setupMs: Schema.optionalKey(Milliseconds),
  imageWaitMs: Schema.optionalKey(Milliseconds),
  imageWaitMissing: Schema.optionalKey(Schema.String),
  productFailed: Schema.optionalKey(Schema.String),
  productDied: Schema.optionalKey(Schema.Array(ProductDeath)),
  overlays: Schema.Array(GitObject),
  outcomes: Schema.Array(JourneyOutcome),
  replay: Schema.String,
  network: Schema.optionalKey(NetworkRecord),
});
export type JourneySideRun = typeof JourneySideRun.Type;

export const GateVerdict = Schema.Literals(["pass", "fail"]);
export type GateVerdict = typeof GateVerdict.Type;

export const GateRun = Schema.Struct({
  forge: Schema.String,
  id: Schema.String,
  attempt: Schema.Int,
  url: Schema.String,
  event: Schema.String,
  ref: Schema.String,
});
export type GateRun = typeof GateRun.Type;

export const noVerdictCauses = ["machines not prepared"] as const;
export const NoVerdict = Schema.Struct({
  cause: Schema.Literals(noVerdictCauses),
  detail: Schema.String,
});
export type NoVerdict = typeof NoVerdict.Type;

export const notStoredCauses = [
  "the store refused or failed",
  "the forge could not return the evidence",
] as const;
export const ProofOutcome = Schema.Union([
  Schema.Struct({ stored: Schema.Literal(true) }),
  Schema.Struct({
    stored: Schema.Literal(false),
    cause: Schema.Literals(notStoredCauses),
    detail: Schema.String,
  }),
]);
export type ProofOutcome = typeof ProofOutcome.Type;

export const GateReport = Schema.Struct({
  schema: Schema.Literal(gateReportVersion),
  commits: Schema.Struct({ head: GitObject, base: GitObject, tested: GitObject }),
  tree: GitObject,
  run: Schema.optionalKey(GateRun),
  platform: Schema.Struct({
    os: Schema.String,
    arch: Schema.String,
    node: Schema.String,
    bun: Schema.String,
    cpus: Schema.Int,
  }),
  group: Schema.optionalKey(MachineGroup),
  startedAt: Schema.String,
  totalMs: Milliseconds,
  steps: Schema.Array(StepResult),
  tests: Schema.optionalKey(TestSummary),
  admissions: Schema.optionalKey(Schema.Array(AdmissionResult)),
  journeys: Schema.optionalKey(Schema.Array(JourneySideRun)),
  proofCode: Schema.Struct({ touched: Schema.Boolean, paths: Schema.Array(Schema.String) }),
  timeline: Schema.optionalKey(Timeline),
  verdict: GateVerdict,
  counts: Schema.optionalKey(
    Schema.Struct({ waitedForAdmission: Schema.Boolean, because: Schema.String }),
  ),
  late: Schema.optionalKey(Schema.String),
  inputs: Schema.optionalKey(Schema.String),
  noVerdict: Schema.optionalKey(NoVerdict),
  proof: Schema.optionalKey(ProofOutcome),
  evidenceNotDownloaded: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type GateReport = typeof GateReport.Type;
export const GateReportJson = Schema.fromJsonString(GateReport);

export { proofCodePaths, testFilePattern } from "./gate-paths.ts";
