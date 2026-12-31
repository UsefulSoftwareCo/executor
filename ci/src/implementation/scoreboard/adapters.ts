import { ReleaseRecord } from "../../contracts/release.ts";
import { NoVerdict, ProofOutcome } from "../../contracts/gate.ts";
import { Option, Schema } from "effect";
import {
  cloudDeployDuration,
  pullRequestVerdictDuration,
  releaseDuration,
} from "../../contracts/requirements.ts";
import {
  eventOf,
  releaseSurfaces,
  type Attempt,
  type RunOutcome,
  type Candidate,
  type FlakyEvent,
  type Observation,
  type Setting,
  type Step,
  type RecordedSource,
  type StoredSource,
} from "../../contracts/scoreboard.ts";
import {
  commitUrl,
  isDefaultBranch,
  isPullRequest,
  jobsOf,
  plainStepName,
  runUrl,
  type ForgeJob,
} from "./forge-github.ts";

export type Adapted = {
  readonly sources: ReadonlyArray<RecordedSource>;
  readonly candidates: ReadonlyArray<Candidate>;
  readonly observations: ReadonlyArray<Observation>;
  readonly watched: ReadonlyArray<FlakyEvent>;
  readonly attempts: ReadonlyArray<Attempt>;
  readonly outcomes: ReadonlyArray<RunOutcome>;
  readonly refused: ReadonlyArray<{ readonly source: RecordedSource; readonly why: string }>;
};

const secondsBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 1000;

const round = (value: number) => Math.round(value * 10) / 10;

const step = (
  name: string,
  startSeconds: number | null,
  seconds: number,
  within: string | null = null,
): Step => ({
  name,
  startSeconds: startSeconds === null ? null : round(startSeconds),
  seconds: round(seconds),
  within,
});

const settingOfRef = (ref: string | null, event = ""): Setting =>
  isDefaultBranch(ref) || isPullRequest(event, ref) ? "real" : "rehearsal";

const short = (commit: string) => commit.slice(0, 10);

const ResearchJob = Schema.Struct({
  queue: Schema.Number,
  total: Schema.Number,
  checkout: Schema.Number,
  setup: Schema.Number,
  gate: Schema.Number,
  admission: Schema.optionalKey(Schema.Number),
});

const GateResearchRow = Schema.Struct({
  run: Schema.String,
  label: Schema.String,
  pushToCreated: Schema.Number,
  checks: ResearchJob,
  tests: ResearchJob,
  gateJob: Schema.Struct({ startLagAfterNeeds: Schema.Number }),
  gateJobTotal: Schema.Number,
  steps: Schema.Record(Schema.String, Schema.String),
  admission: Schema.String,
  runCreatedAt: Schema.String,
  pushToResult: Schema.Number,
});

const gateResearchCandidate = (source: StoredSource): Candidate | string => {
  const decoded = Schema.decodeUnknownOption(GateResearchRow)(source.body);
  if (Option.isNone(decoded)) return "not a gate research log row";
  const row = decoded.value;
  const [name, job] =
    row.checks.queue + row.checks.total >= row.tests.queue + row.tests.total
      ? (["checks", row.checks] as const)
      : (["tests", row.tests] as const);
  const work = job.gate + (job.admission ?? 0);
  const parts: ReadonlyArray<readonly [string, number]> = [
    ["The forge notices the push and creates the run", row.pushToCreated],
    [`Wait for a machine (${name}, the longer of two)`, job.queue],
    ["Check out the code", job.checkout],
    ["Install tools and dependencies", job.setup],
    [
      row.admission.startsWith("admitted")
        ? "Run the steps and admit the changed test"
        : "Run the steps",
      work,
    ],
    ["Save and pass on results", Math.max(0, job.total - job.checkout - job.setup - work)],
    ["Wait for the final job", row.gateJob.startLagAfterNeeds],
    ["Final job: merge the reports, post the verdict", row.gateJobTotal],
  ];
  const steps = parts.reduce<Array<Step>>((all, [label, seconds]) => {
    const start = all.reduce((sum, entry) => sum + entry.seconds, 0);
    return [...all, step(label, start, seconds)];
  }, []);
  const accounted = steps.reduce((sum, entry) => sum + entry.seconds, 0);
  const rest = row.pushToResult - accounted;
  const testsPassed = row.steps.test?.startsWith("p") ?? false;
  return {
    requirement: pullRequestVerdictDuration.id,
    run: row.run,
    title: row.label,
    setting: settingOfRef(source.ref),
    where: `gate, ${source.ref === null ? "a push" : `pushes to ${source.ref.replace("refs/heads/", "")}`}`,
    startedAt: new Date(Date.parse(row.runCreatedAt) - row.pushToCreated * 1000).toISOString(),
    seconds: round(row.pushToResult),
    steps: Math.abs(rest) >= 1 ? [...steps, step("Not accounted for", accounted, rest)] : steps,
    links: [{ label: "run", url: runUrl(row.run) }],
    commit: null,
    origin: source.origin,
    clockGap: null,
    invalid:
      row.admission === "pending" && testsPassed
        ? "The verdict did not wait for the admission this change needed, so it was not a verdict on everything the change needs."
        : null,
  };
};

const TimelineStep = Schema.Struct({
  name: Schema.String,
  startedAt: Schema.NullOr(Schema.String),
  completedAt: Schema.NullOr(Schema.String),
});

const TimelineJob = Schema.Struct({
  name: Schema.String,
  createdAt: Schema.NullOr(Schema.String),
  startedAt: Schema.NullOr(Schema.String),
  completedAt: Schema.NullOr(Schema.String),
  steps: Schema.Array(TimelineStep),
});

const GateReportFacts = Schema.Struct({
  schema: Schema.String,
  commits: Schema.Struct({ head: Schema.String, tested: Schema.String }),
  tree: Schema.String,
  run: Schema.optionalKey(
    Schema.Struct({
      id: Schema.String,
      attempt: Schema.Number,
      url: Schema.String,
      event: Schema.String,
      ref: Schema.String,
    }),
  ),
  platform: Schema.Struct({
    os: Schema.String,
    arch: Schema.String,
    node: Schema.String,
    bun: Schema.String,
  }),
  steps: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      outcome: Schema.String,
      inputs: Schema.Struct({ key: Schema.String }),
    }),
  ),
  tests: Schema.optionalKey(
    Schema.Struct({
      failures: Schema.Array(Schema.Struct({ file: Schema.String, name: Schema.String })),
    }),
  ),
  admission: Schema.optionalKey(Schema.Struct({ state: Schema.String })),
  admissions: Schema.optionalKey(Schema.Array(Schema.Struct({ state: Schema.String }))),
  counts: Schema.optionalKey(Schema.Struct({ waitedForAdmission: Schema.Boolean })),
  journeys: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        side: Schema.String,
        commit: Schema.String,
        overlays: Schema.optionalKey(Schema.Array(Schema.String)),
        isolation: Schema.String,
        outcomes: Schema.Array(
          Schema.Struct({
            journey: Schema.String,
            status: Schema.String,
            detail: Schema.optionalKey(Schema.String),
          }),
        ),
        productDied: Schema.optionalKey(
          Schema.Array(Schema.Struct({ worker: Schema.String, cause: Schema.String })),
        ),
      }),
    ),
  ),
  noVerdict: Schema.optionalKey(NoVerdict),
  evidenceNotDownloaded: Schema.optionalKey(Schema.Array(Schema.String)),
  proof: Schema.optionalKey(ProofOutcome),
  timeline: Schema.optionalKey(
    Schema.Struct({
      runCreatedAt: Schema.String,
      readAt: Schema.String,
      pushedAt: Schema.optionalKey(Schema.String),
      verdictPostedAt: Schema.optionalKey(Schema.String),
      jobs: Schema.Array(TimelineJob),
    }),
  ),
  verdict: Schema.String,
});
type GateReportFacts = typeof GateReportFacts.Type;

export const gateClockGap =
  "The gate does not record the push or the moment it posts its verdict, so this clock starts when the forge created the run (about 3 s after the push in round one) and stops when the final job read the run's timeline, a few seconds before it posted.";

const gateSteps = (timeline: NonNullable<GateReportFacts["timeline"]>): ReadonlyArray<Step> => {
  const origin = timeline.pushedAt ?? timeline.runCreatedAt;
  const stopped = timeline.verdictPostedAt ?? timeline.readAt;
  const finished = timeline.jobs.filter(
    (job) => job.completedAt !== null && job.startedAt !== null && job.createdAt !== null,
  );
  const critical = finished.toSorted((left, right) =>
    right.completedAt!.localeCompare(left.completedAt!),
  )[0];
  if (critical === undefined) return [];
  const final = timeline.jobs.find(
    (job) => job.completedAt === null && job.startedAt !== null && job.startedAt <= stopped,
  );
  const grouped = new Map<string, { start: number; seconds: number }>();
  for (const entry of critical.steps) {
    if (entry.startedAt === null || entry.completedAt === null) continue;
    const name = plainStepName(entry.name);
    const seconds = secondsBetween(entry.startedAt, entry.completedAt);
    const start = secondsBetween(origin, entry.startedAt);
    const known = grouped.get(name);
    grouped.set(
      name,
      known === undefined
        ? { start, seconds }
        : { start: Math.min(known.start, start), seconds: known.seconds + seconds },
    );
  }
  return [
    ...(timeline.pushedAt === undefined
      ? []
      : [
          step(
            "The forge notices the push and creates the run",
            0,
            secondsBetween(origin, timeline.runCreatedAt),
          ),
        ]),
    step(
      `Wait for a machine (${critical.name}, the job that finished last)`,
      secondsBetween(origin, timeline.runCreatedAt),
      secondsBetween(timeline.runCreatedAt, critical.startedAt!),
    ),
    ...[...grouped.entries()].map(([name, value]) => step(name, value.start, value.seconds)),
    ...(final === undefined
      ? []
      : [
          step(
            "Wait for the final job",
            secondsBetween(origin, critical.completedAt!),
            secondsBetween(critical.completedAt!, final.startedAt!),
          ),
          step(
            "Final job: merge the reports, decide the verdict",
            secondsBetween(origin, final.startedAt!),
            secondsBetween(final.startedAt!, stopped),
          ),
        ]),
  ];
};

const gateReportAdapted = (
  source: StoredSource,
): Pick<Adapted, "candidates" | "observations" | "attempts" | "outcomes"> | string => {
  const decoded = Schema.decodeUnknownOption(GateReportFacts)(source.body);
  if (Option.isNone(decoded)) return "not a gate report this adapter can read";
  const report = decoded.value;
  if (report.run === undefined) return "a local gate run, with no run to link to";
  const run = report.run;
  const setting = settingOfRef(run.ref, run.event);
  const at = report.timeline?.readAt ?? source.addedAt;
  const runLink = { label: `run ${run.id}`, url: run.url };
  const platform = `${report.platform.os}-${report.platform.arch} node ${report.platform.node} bun ${report.platform.bun}`;
  const failures = (report.tests?.failures ?? []).map(
    (failure) => `${failure.file} › ${failure.name}`,
  );
  const observations: Array<Observation> = report.steps.flatMap((entry) =>
    entry.outcome === "passed" || entry.outcome === "failed"
      ? [
          {
            check: `gate step ${entry.id}`,
            input: `inputs ${entry.inputs.key.slice(0, 16)} (tree ${short(report.tree)}, ${platform})`,
            outcome: entry.outcome,
            at,
            run: runLink,
            setting,
            detail: entry.id === "test" && failures.length > 0 ? failures.join("; ") : null,
            origin: source.origin,
          },
        ]
      : [],
  );
  const journeyObservations: Array<Observation> = (report.journeys ?? []).flatMap((side) => {
    const input = `product ${short(side.commit)}${(side.overlays ?? []).length > 0 ? ` with ${(side.overlays ?? []).map(short).join(", ")}` : ""}, journey code from tree ${short(report.tree)}, ${side.isolation}`;
    return side.outcomes.flatMap((outcome) =>
      outcome.status === "passed" || outcome.status === "failed"
        ? [
            {
              check: `journey ${outcome.journey}`,
              input,
              outcome: outcome.status,
              at,
              run: runLink,
              setting,
              detail: outcome.detail ?? null,
              origin: source.origin,
            },
          ]
        : [],
    );
  });
  const testsPassed = report.steps.some(
    (entry) => entry.id === "test" && (entry.outcome === "passed" || entry.outcome === "reused"),
  );
  const pending =
    report.counts !== undefined
      ? !report.counts.waitedForAdmission
      : (report.admission?.state === "pending" && testsPassed) ||
        (report.admissions ?? []).some((admission) => admission.state === "pending");
  const timeline = report.timeline;
  const outcomeOf = (kind: RunOutcome["kind"], cause: string, detail: string): RunOutcome => ({
    kind,
    cause,
    at,
    run: runLink,
    setting,
    detail,
    origin: source.origin,
  });
  const outcomes: Array<RunOutcome> = [
    ...(report.noVerdict === undefined
      ? []
      : [outcomeOf("no verdict", report.noVerdict.cause, report.noVerdict.detail)]),
    ...(report.proof === undefined || report.proof.stored
      ? []
      : [outcomeOf("proof not stored", report.proof.cause, report.proof.detail)]),
    ...(report.evidenceNotDownloaded === undefined || report.evidenceNotDownloaded.length === 0
      ? []
      : [
          outcomeOf(
            "evidence not downloaded",
            "the forge could not return some machines' evidence",
            `${report.evidenceNotDownloaded.length} machine${report.evidenceNotDownloaded.length === 1 ? "" : "s"}: ${report.evidenceNotDownloaded.join(", ")}`,
          ),
        ]),
    ...(report.journeys ?? []).flatMap((side) =>
      (side.productDied ?? []).map((death) =>
        outcomeOf(
          "Cloud worker died",
          `${death.worker} on the ${side.side === "after" ? "head" : "base"} side`,
          death.cause,
        ),
      ),
    ),
  ];
  const candidates: Array<Candidate> =
    timeline === undefined || run.attempt !== 1 || report.noVerdict !== undefined
      ? []
      : [
          {
            requirement: pullRequestVerdictDuration.id,
            run: run.id,
            title: `${report.verdict === "pass" ? "passed" : "failed"} on ${short(report.commits.head)}`,
            setting,
            where: `gate, ${run.event === "push" ? "pushes to" : "pull requests into"} ${run.ref.replace("refs/heads/", "")}`,
            startedAt: timeline.pushedAt ?? timeline.runCreatedAt,
            seconds: round(
              secondsBetween(
                timeline.pushedAt ?? timeline.runCreatedAt,
                timeline.verdictPostedAt ?? timeline.readAt,
              ),
            ),
            steps: gateSteps(timeline),
            links: [runLink, { label: "commit", url: commitUrl(report.commits.head) }],
            commit: report.commits.head,
            origin: source.origin,
            clockGap:
              timeline.pushedAt !== undefined && timeline.verdictPostedAt !== undefined
                ? null
                : gateClockGap,
            invalid: pending
              ? "The verdict did not wait for an admission this change needed, so it was not a verdict on everything the change needs."
              : null,
          },
        ];
  const attempts: Array<Attempt> =
    isDefaultBranch(run.ref) &&
    run.event === "push" &&
    run.attempt === 1 &&
    report.noVerdict === undefined
      ? [
          {
            measure: "main-first-attempt-green",
            subject: report.commits.head,
            at,
            firstAttempt: report.verdict === "pass",
            setting: "real",
            detail: `gate said ${report.verdict} on the first attempt`,
            run: runLink,
            origin: source.origin,
          },
        ]
      : [];
  return {
    candidates,
    observations: [...observations, ...journeyObservations],
    attempts,
    outcomes,
  };
};

const DeployFacts = Schema.Struct({
  format: Schema.Literals([1, 2]),
  stage: Schema.String,
  commit: Schema.String,
  outcome: Schema.String,
  landedAt: Schema.NullOr(Schema.String),
  startedAt: Schema.String,
  servingAt: Schema.NullOr(Schema.String),
  phases: Schema.Array(
    Schema.Struct({ phase: Schema.String, startedAt: Schema.String, seconds: Schema.Number }),
  ),
  supersededBy: Schema.optionalKey(Schema.NullOr(Schema.String)),
  runUrl: Schema.NullOr(Schema.String),
});
type DeployFacts = typeof DeployFacts.Type;

const phaseWords: Readonly<Record<string, string>> = {
  confirm: "Confirm the commit may deploy",
  bundles: "Fetch what the pull request already built",
  deploy: "Deploy: load the deploy program, work out what changed, upload",
  probe: "Check from outside that it is live",
};

const productionStage = "v2";

const deployCandidate = (
  source: RecordedSource,
  record: DeployFacts,
  records: ReadonlyArray<DeployFacts>,
  jobs: ReadonlyMap<string, ReadonlyArray<ForgeJob>>,
): Candidate => {
  const servedBy =
    record.outcome === "superseded" && record.supersededBy
      ? records.find((other) => other.commit === record.supersededBy && other.servingAt !== null)
      : undefined;
  const servingAt = servedBy?.servingAt ?? record.servingAt;
  const landedAt = record.landedAt;
  const runId = record.runUrl?.split("/").at(-1) ?? null;
  const deployJob =
    runId === null
      ? undefined
      : jobs.get(runId)?.find((job) => !job.skipped && job.startedAt !== null);
  const beforeStart: ReadonlyArray<Step> =
    landedAt === null
      ? []
      : deployJob === undefined || deployJob.createdAt === null || deployJob.startedAt === null
        ? [
            step(
              "Before the deploy program started: machine, setup, install",
              0,
              secondsBetween(landedAt, record.startedAt),
            ),
          ]
        : (() => {
            const install = deployJob.steps.find((entry) => /install/iu.test(entry.name));
            const deployStep = deployJob.steps.find((entry) => entry.name === "Deploy");
            const installStart = install?.startedAt ?? deployJob.startedAt;
            const installEnd = install?.completedAt ?? deployJob.startedAt;
            const programFrom = deployStep?.startedAt ?? installEnd;
            return [
              step(
                "The forge notices the merge and creates the job",
                0,
                secondsBetween(landedAt, deployJob.createdAt),
              ),
              step(
                "Wait for a machine",
                secondsBetween(landedAt, deployJob.createdAt),
                secondsBetween(deployJob.createdAt, deployJob.startedAt),
              ),
              step(
                "Start the machine, check out, set up Bun",
                secondsBetween(landedAt, deployJob.startedAt),
                secondsBetween(deployJob.startedAt, installStart),
              ),
              step(
                "Install dependencies",
                secondsBetween(landedAt, installStart),
                secondsBetween(installStart, installEnd),
              ),
              step(
                "Start the deploy program",
                secondsBetween(landedAt, programFrom),
                Math.max(0, secondsBetween(programFrom, record.startedAt)),
              ),
            ];
          })();
  const phases =
    landedAt === null || record.servingAt === null
      ? []
      : record.phases
          .filter((phase) => phase.startedAt < record.servingAt!)
          .map((phase) =>
            step(
              phaseWords[phase.phase] ?? phase.phase,
              secondsBetween(landedAt, phase.startedAt),
              phase.seconds,
            ),
          );
  const real = record.stage === productionStage;
  return {
    requirement: cloudDeployDuration.id,
    run: runId ?? `${record.stage}-${record.commit}`,
    title: `${source.origin.row === undefined ? "" : `${source.origin.row}: `}${
      servedBy === undefined
        ? `${short(record.commit)} ${record.outcome}`
        : `${short(record.commit)} served through ${short(servedBy.commit)}`
    }`,
    setting: real ? "real" : "rehearsal",
    where: real
      ? "production"
      : `test stage ${record.stage}, fresh ${deployJob?.runner?.startsWith("blacksmith") === true ? "Blacksmith" : "GitHub-hosted"} machine`,
    startedAt: landedAt ?? record.startedAt,
    seconds:
      landedAt === null || servingAt === null ? 0 : round(secondsBetween(landedAt, servingAt)),
    steps: servedBy === undefined ? [...beforeStart, ...phases] : [],
    links: [
      ...(record.runUrl === null ? [] : [{ label: `run ${runId}`, url: record.runUrl }]),
      { label: "commit", url: commitUrl(record.commit) },
    ],
    commit: record.commit,
    origin: source.origin,
    clockGap: null,
    invalid:
      landedAt === null
        ? "The record has no landing time, so the clock has no start."
        : servingAt === null
          ? `This deploy ended ${record.outcome} and never served; its merge counts when a later deploy that contains it serves.`
          : null,
  };
};

const WarmRow = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  commit: Schema.String,
  landedAt: Schema.String,
  landedToServing: Schema.Number,
  phases: Schema.Record(Schema.String, Schema.Number),
});

const warmCandidate = (source: StoredSource): Candidate | string => {
  const decoded = Schema.decodeUnknownOption(WarmRow)(source.body);
  if (Option.isNone(decoded)) return "not a warm-deployer research log row";
  const row = decoded.value;
  const onClock = ["confirm", "bundles", "deploy", "probe"].filter((phase) => phase in row.phases);
  const inPhases = onClock.reduce((sum, phase) => sum + row.phases[phase]!, 0);
  const before = Math.max(0, row.landedToServing - inPhases);
  const steps = onClock.reduce<Array<Step>>(
    (all, phase) => {
      const start = all.reduce((sum, entry) => sum + entry.seconds, 0);
      return [...all, step(phaseWords[phase] ?? phase, start, row.phases[phase]!)];
    },
    [step("Start the deploy program on the waiting machine", 0, before)],
  );
  return {
    requirement: cloudDeployDuration.id,
    run: row.id,
    title: `${row.id}: ${row.kind}`,
    setting: "experiment",
    where: "deployer kept running on a workspace host, test stage",
    startedAt: row.landedAt,
    seconds: round(row.landedToServing),
    steps,
    links: [{ label: "commit", url: commitUrl(row.commit) }],
    commit: row.commit,
    origin: source.origin,
    clockGap:
      "Started by hand right after the push, so it leaves out the 4 to 9 s a forge takes to notice the push and start a job.",
    invalid: null,
  };
};

const TableRow = Schema.Struct({
  requirement: Schema.Literal(cloudDeployDuration.id),
  run: Schema.String,
  title: Schema.String,
  commit: Schema.String,
  landedAt: Schema.String,
  seconds: Schema.Number,
  where: Schema.String,
});

const tableCandidate = (source: StoredSource): Candidate | string => {
  const decoded = Schema.decodeUnknownOption(TableRow)(source.body);
  if (Option.isNone(decoded)) return "not a report table row this adapter can read";
  const row = decoded.value;
  return {
    requirement: row.requirement,
    run: row.run,
    title: row.title,
    setting: settingOfRef(source.ref),
    where: row.where,
    startedAt: row.landedAt,
    seconds: row.seconds,
    steps: [],
    links: [{ label: "commit", url: commitUrl(row.commit) }],
    commit: row.commit,
    origin: source.origin,
    clockGap: null,
    invalid: null,
  };
};

const ReleaseFacts = ReleaseRecord;
type ReleaseFacts = typeof ReleaseFacts.Type;

const releaseCandidate = (source: RecordedSource, record: ReleaseFacts): Candidate => {
  const timed = record.phases.filter((phase) => phase.startedAt !== "");
  const jobOf = (job: string | undefined) =>
    job === undefined
      ? null
      : (timed.find((phase) => phase.name.endsWith(`/ ${job}`) || phase.name === `job ${job}`)
          ?.name ?? null);
  const steps = [
    ...timed.map((phase) =>
      step(
        phase.name.replace(/^job /u, "Job: "),
        secondsBetween(record.triggeredAt, phase.startedAt),
        phase.seconds,
      ),
    ),
    ...record.phases
      .filter((phase) => phase.startedAt === "")
      .map((phase) => step(phase.name, null, phase.seconds, jobOf(phase.job))),
  ].map((entry) =>
    entry.within === null ? entry : { ...entry, within: entry.within.replace(/^job /u, "Job: ") },
  );
  const recorded = new Set(record.surfaces.map((surface) => surface.name));
  const missing = releaseSurfaces.filter((surface) => !recorded.has(surface));
  const real = record.destination === "public";
  const runLink = record.run.startsWith("http") ? [{ label: "run", url: record.run }] : [];
  return {
    requirement: releaseDuration.id,
    run: `${record.version} ${record.run}`,
    title: `${record.version}, ${record.path}${record.rehearsalCase === undefined ? "" : ` (${record.rehearsalCase})`}`,
    setting: real ? "real" : "rehearsal",
    where: real ? "public release" : "rehearsal release to stand-in channels",
    startedAt: record.triggeredAt,
    seconds:
      record.lastSurfaceAt === undefined
        ? 0
        : round(secondsBetween(record.triggeredAt, record.lastSurfaceAt)),
    steps,
    links: [...runLink, { label: "commit", url: commitUrl(record.commit) }],
    commit: record.commit,
    origin: source.origin,
    clockGap:
      missing.length === 0
        ? null
        : `The record has no time for ${missing.join(", ")}, so this clock stops at the last surface it does record${
            (record.unmeasured ?? []).length === 0
              ? "."
              : `: ${(record.unmeasured ?? []).map((entry) => `${entry.surface}: ${entry.why}`).join("; ")}`
          }`,
    invalid:
      record.outcome === "published" && record.lastSurfaceAt !== undefined
        ? null
        : `This attempt ${record.outcome === "interrupted" ? "was interrupted" : "failed"} before every surface served.`,
  };
};

const releaseAttempts = (
  records: ReadonlyArray<{ readonly source: RecordedSource; readonly record: ReleaseFacts }>,
): ReadonlyArray<Attempt> => {
  const byVersion = new Map<string, Array<{ source: RecordedSource; record: ReleaseFacts }>>();
  for (const entry of records) {
    const key = `${entry.record.destination} ${entry.record.version}`;
    byVersion.set(key, [...(byVersion.get(key) ?? []), entry]);
  }
  return [...byVersion.values()].map((attempts) => {
    const ordered = attempts.toSorted((left, right) =>
      left.record.triggeredAt.localeCompare(right.record.triggeredAt),
    );
    const first = ordered[0]!;
    const clean = first.record.outcome === "published" && first.record.retries.length === 0;
    const published = ordered.some((entry) => entry.record.outcome === "published");
    return {
      measure: "release-first-attempt",
      subject: first.record.version,
      at: first.record.triggeredAt,
      firstAttempt: clean,
      setting: first.record.destination === "public" ? "real" : "rehearsal",
      detail: clean
        ? "published by its first attempt, with nothing retried"
        : `${ordered.length} attempt${ordered.length === 1 ? "" : "s"}; first ${first.record.outcome}${first.record.retries.length > 0 ? `, ${first.record.retries.length} retried` : ""}${published ? "" : "; not yet published"}`,
      run: first.record.run.startsWith("http")
        ? { label: "first attempt", url: first.record.run }
        : { label: "first attempt", url: commitUrl(first.record.commit) },
      origin: first.source.origin,
    };
  });
};

const FlakeEventFacts = Schema.Struct({
  schema: Schema.Literal("executor-flake-event/v1"),
  commit: Schema.String,
  tree: Schema.String,
  step: Schema.String,
  key: Schema.String,
  recorded: Schema.Struct({
    outcome: Schema.Literals(["passed", "failed"]),
    runUrl: Schema.optionalKey(Schema.String),
    recordedAt: Schema.String,
  }),
  observed: Schema.Struct({
    outcome: Schema.Literals(["passed", "failed"]),
    runUrl: Schema.optionalKey(Schema.String),
    observedAt: Schema.String,
  }),
  tests: Schema.Array(Schema.Struct({ file: Schema.String, name: Schema.String })),
});

const flakeEvent = (source: StoredSource): FlakyEvent | string => {
  const decoded = Schema.decodeUnknownOption(FlakeEventFacts)(source.body);
  if (Option.isNone(decoded)) return "not a flake event this adapter can read";
  const event = decoded.value;
  const setting = settingOfRef(source.ref);
  const input = `inputs ${event.key.slice(0, 16)} (tree ${short(event.tree)})`;
  const detail =
    event.tests.length === 0
      ? null
      : event.tests.map((test) => `${test.file} › ${test.name}`).join("; ");
  const side = (
    outcome: Observation["outcome"],
    url: string | undefined,
    at: string,
    label: string,
  ): Observation => ({
    check: `gate step ${event.step}`,
    input,
    outcome,
    at,
    run: { label, url: url ?? commitUrl(event.commit) },
    setting,
    detail,
    origin: source.origin,
  });
  return eventOf(
    side(
      event.recorded.outcome,
      event.recorded.runUrl,
      event.recorded.recordedAt,
      "recorded by the gate",
    ),
    side(event.observed.outcome, event.observed.runUrl, event.observed.observedAt, "flake watch"),
    "flake-watch",
  );
};

const withoutBody = ({ schema, kind, id, origin, ref, addedAt }: StoredSource): RecordedSource => ({
  schema,
  kind,
  id,
  origin,
  ref,
  addedAt,
});

export const adapting = () => {
  const sources: Array<RecordedSource> = [];
  const refused: Array<{ source: RecordedSource; why: string }> = [];
  const candidates: Array<Candidate> = [];
  const observations: Array<Observation> = [];
  const watched: Array<FlakyEvent> = [];
  const attempts: Array<Attempt> = [];
  const outcomes: Array<RunOutcome> = [];
  const jobs = new Map<string, ReadonlyArray<ForgeJob>>();
  const deploys: Array<{ source: RecordedSource; record: DeployFacts }> = [];
  const releases: Array<{ source: RecordedSource; record: ReleaseFacts }> = [];
  const texts = new Map<string, string>();
  const shared = (text: string) => {
    const known = texts.get(text);
    if (known === undefined) texts.set(text, text);
    return known ?? text;
  };
  const add = (source: StoredSource) => {
    const recorded = withoutBody(source);
    sources.push(recorded);
    const refuse = (why: string) => {
      refused.push({ source: recorded, why });
    };
    const single = (result: Candidate | string) => {
      if (typeof result === "string") refuse(result);
      else candidates.push(result);
    };
    if (source.kind === "forge-jobs") {
      const read = jobsOf(source.body);
      if (read === undefined) refuse("not a job list this forge adapter can read");
      else jobs.set(read.run, read.jobs);
    }
    if (source.kind === "deploy-record")
      Option.match(Schema.decodeUnknownOption(DeployFacts)(source.body), {
        onNone: () => refuse("not a deploy record this adapter can read"),
        onSome: (record) => {
          deploys.push({ source: recorded, record });
        },
      });
    if (source.kind === "release-record")
      Option.match(Schema.decodeUnknownOption(ReleaseFacts)(source.body), {
        onNone: () => refuse("not a release record this adapter can read"),
        onSome: (record) => {
          releases.push({ source: recorded, record });
        },
      });
    if (source.kind === "gate-research-log") single(gateResearchCandidate(source));
    if (source.kind === "deploy-research-log") single(warmCandidate(source));
    if (source.kind === "report-table") single(tableCandidate(source));
    if (source.kind === "gate-report") {
      const result = gateReportAdapted(source);
      if (typeof result === "string") refuse(result);
      else {
        candidates.push(...result.candidates);
        for (const observation of result.observations)
          observations.push({ ...observation, check: shared(observation.check) });
        attempts.push(...result.attempts);
        outcomes.push(...result.outcomes);
      }
    }
    if (source.kind === "flake-event") {
      const result = flakeEvent(source);
      if (typeof result === "string") refuse(result);
      else watched.push(result);
    }
  };
  const adapted = (): Adapted => {
    const records = deploys.map((entry) => entry.record);
    return {
      sources,
      candidates: [
        ...deploys.map(({ source, record }) => deployCandidate(source, record, records, jobs)),
        ...releases.map(({ source, record }) => releaseCandidate(source, record)),
        ...candidates,
      ],
      observations,
      watched,
      attempts: [...releaseAttempts(releases), ...attempts],
      outcomes,
      refused,
    };
  };
  return { add, adapted };
};

export const adapt = (sources: Iterable<StoredSource>): Adapted => {
  const reading = adapting();
  for (const source of sources) reading.add(source);
  return reading.adapted();
};
