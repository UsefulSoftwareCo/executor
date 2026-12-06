import {
  GateReportJson,
  type AdmissionResult,
  type GateReport,
  type JourneySideRun,
  type StepResult,
} from "./gate.ts";
import { ownerReviewReasons, type ProofManifest } from "./proof-manifest.ts";
import { BundleToken, proofStoreOrigin } from "./proof-store.ts";
import { pullRequestVerdictDuration } from "./requirements.ts";
import { Result, Schema } from "effect";

export const verdictExitCodes = {
  pass: 0,
  fail: 1,
  "admission-pending": 2,
  inconclusive: 3,
  "no-verdict": 4,
  "not-started": 5,
  superseded: 6,
  "gave-up": 7,
  error: 8,
} as const;
export type VerdictOutcome = keyof typeof verdictExitCodes;

export const verdictMeanings: { readonly [Outcome in VerdictOutcome]: string } = {
  pass: "the gate passed this commit",
  fail: "the gate failed this commit; each cause is printed with its reproduce command",
  "admission-pending":
    "the gate failed only because new or changed tests or journeys still await admission; the code is not at fault",
  inconclusive:
    "the gate passed, but the change touches the code that produces proof, so the proof needs its owner's review",
  "no-verdict":
    "no verdict: the gate could not read its own results, or machines it needed could not be prepared and never reached their tests while nothing that ran failed, or the gate failed and nothing readable says why; none of these says the code is at fault",
  "not-started": "no gate run exists for this commit; the reason is printed as far as GitHub says",
  superseded:
    "a newer push replaced this commit, or its run was cancelled, before a verdict stood; wait for the new head",
  "gave-up": "the wait reached --max; the command to resume is printed",
  error: "the tool could not ask: a bad argument, or an error from GitHub, which is printed as is",
};

export const verdictWaiting = {
  intervalSeconds: 10,
  maxSeconds: 540,
  startSeconds: 60,
  proofSeconds: 60,
  clockSkewSeconds: 60,
  reserveRequests: 2000,
  requestSeconds: 20,
  outageSeconds: 120,
} as const;

export type GithubAnswer = {
  readonly status: number | undefined;
  readonly rateLimited: boolean;
  readonly detail: string;
};

export const transientAnswer = (answer: GithubAnswer) =>
  answer.status === undefined ||
  answer.status >= 500 ||
  answer.status === 429 ||
  (answer.status === 403 && answer.rateLimited);

export type Outage = {
  readonly sinceMs: number;
  readonly sinceIso: string;
  readonly attempts: number;
  readonly last: string;
};

export type PatienceStep =
  | { readonly next: "retry"; readonly outage: Outage; readonly first: boolean }
  | {
      readonly next: "stop";
      readonly reason: "not-transient" | "bound-spent";
      readonly message: string;
    };

const answerText = (what: string, answer: GithubAnswer) =>
  `${what}: ${answer.status === undefined ? "no answer" : `GitHub answered ${answer.status}`}${answer.rateLimited ? " (the shared rate limit is used up)" : ""}${answer.detail === "" ? "" : `: ${answer.detail.slice(0, 200)}`}`;

export const afterFailure = (input: {
  readonly outage: Outage | undefined;
  readonly answer: GithubAnswer;
  readonly what: string;
  readonly nowMs: number;
  readonly nowIso: string;
  readonly deadlineMs: number;
  readonly intervalMs: number;
}): PatienceStep => {
  const last = answerText(input.what, input.answer);
  if (!transientAnswer(input.answer))
    return {
      next: "stop",
      reason: "not-transient",
      message: `${last}; that is GitHub's answer, not a passing outage, so the wait ends`,
    };
  const outage: Outage = {
    sinceMs: input.outage?.sinceMs ?? input.nowMs,
    sinceIso: input.outage?.sinceIso ?? input.nowIso,
    attempts: (input.outage?.attempts ?? 0) + 1,
    last,
  };
  if (input.nowMs + input.intervalMs > input.deadlineMs)
    return {
      next: "stop",
      reason: "bound-spent",
      message: `GitHub has not answered since ${outage.sinceIso} (${outage.attempts} attempt${outage.attempts === 1 ? "" : "s"}; the last: ${last}), and the wait's bound is spent, so nothing about the run is known; run the same command again once GitHub answers`,
    };
  return { next: "retry", outage, first: input.outage === undefined };
};

export const outageNote = (outage: Outage, nowMs: number) =>
  `GitHub did not answer from ${outage.sinceIso} for ${Math.round((nowMs - outage.sinceMs) / 1000)} s (${outage.attempts} attempt${outage.attempts === 1 ? "" : "s"}, the last: ${outage.last}); the wait carried on`;

export const gateWorkflowFile = "proof.yml";
export const gateCheckName = "gate";
export const proofStatusContext = "proof";

export type GateCheck = {
  readonly status: string;
  readonly conclusion: string | null;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly runId: string | undefined;
  readonly url: string;
};

export type ProofStatus = {
  readonly state: string;
  readonly description: string;
  readonly targetUrl: string;
  readonly createdAt: string;
};

export type RunFacts = {
  readonly id: string;
  readonly attempt: number;
  readonly event: string;
  readonly headSha: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly createdAt: string;
  readonly startedAt?: string;
  readonly url: string;
};

export type PullFacts = {
  readonly number: number;
  readonly head: string;
  readonly state: string;
  readonly merged: boolean;
  readonly draft: boolean;
  readonly mergeable: boolean | null;
  readonly mergeableState: string;
};

export type Annotation = {
  readonly level: string;
  readonly title: string;
  readonly message: string;
};

export type WorkflowOnRef = { readonly present: boolean; readonly mentionsDrafts: boolean };

export type StoredReport =
  | {
      readonly read: "manifest";
      readonly manifest: ProofManifest;
      readonly report: GateReport | undefined;
    }
  | { readonly read: "unusable"; readonly why: string };

export type FetchedFile = {
  readonly text: string;
  readonly bytes: number;
  readonly sha256: string;
};

export const bundleFileMatches = (
  named: { readonly sha256: string; readonly bytes: number },
  file: FetchedFile,
) => file.sha256 === named.sha256 && file.bytes === named.bytes;

export const storedGateReport = (input: {
  readonly manifest: ProofManifest;
  readonly file: FetchedFile;
}): StoredReport => {
  const named = input.manifest.reports?.gate;
  if (named === undefined) return { read: "manifest", manifest: input.manifest, report: undefined };
  if (!bundleFileMatches(named, input.file))
    return {
      read: "unusable",
      why: `the gate's report in the stored proof (${named.path}) is not the file its manifest names: its hash or size differs, so it is not read`,
    };
  const decoded = Schema.decodeUnknownResult(GateReportJson)(input.file.text);
  if (Result.isFailure(decoded))
    return {
      read: "unusable",
      why: `the gate's report in the stored proof does not decode against this checkout's gate contract: ${String(decoded.failure).split("\n")[0]?.slice(0, 160) ?? ""}`,
    };
  const report = decoded.success;
  if (
    report.commits.head !== input.manifest.commits.head ||
    report.run?.id !== input.manifest.run.id
  )
    return {
      read: "unusable",
      why: `the gate's report in the stored proof is for ${short(report.commits.head)}, run ${report.run?.id ?? "unknown"}, not the proof's own commit and run, so it is not read`,
    };
  return { read: "manifest", manifest: input.manifest, report };
};

export type ArtifactReport =
  | { readonly read: "report"; readonly report: GateReport }
  | { readonly read: "unusable"; readonly why: string };

export const gateReportArtifact = "gate-report";

export type VerdictFacts = {
  readonly asked: string;
  readonly pullNumber: number | undefined;
  readonly olderHeads: ReadonlyArray<string>;
  readonly pull: PullFacts | undefined;
  readonly runs: ReadonlyArray<RunFacts>;
  readonly gate: GateCheck | undefined;
  readonly run: RunFacts | undefined;
  readonly proof: ProofStatus | undefined;
  readonly report: StoredReport | undefined;
  readonly artifact: ArtifactReport | undefined;
  readonly annotations: ReadonlyArray<Annotation> | undefined;
  readonly workflow: WorkflowOnRef | undefined;
  readonly gateFinishedSeenMs: number | undefined;
  readonly wanted: RunEvent;
  readonly checks: ReadonlyArray<GateCheck>;
  readonly proofs: ReadonlyArray<ProofStatus>;
  readonly otherBundles: ReadonlyArray<string>;
};

export const runEvents = ["pull_request", "push"] as const;
export type RunEvent = (typeof runEvents)[number];

export const ofAskedRun = (facts: VerdictFacts): VerdictFacts => {
  const runs = facts.runs.filter((run) => run.event === facts.wanted);
  const ids = new Set(runs.map((run) => run.id));
  const gate = facts.checks
    .filter((check) => check.runId !== undefined && ids.has(check.runId))
    .toSorted((left, right) => (right.startedAt ?? "").localeCompare(left.startedAt ?? ""))[0];
  const runId = gate?.runId ?? runs[0]?.id;
  const proof =
    runId === undefined
      ? undefined
      : facts.proofs.find((status) => {
          const target = runIdOf(status.targetUrl);
          if (target !== undefined) return target === runId;
          const bundle = bundleOf(status.targetUrl);
          return bundle !== undefined && !facts.otherBundles.includes(bundle.viewer);
        });
  return { ...facts, runs, gate, proof };
};

export const noFacts = (asked: string, pullNumber: number | undefined): VerdictFacts => ({
  asked,
  pullNumber,
  olderHeads: [],
  pull: undefined,
  runs: [],
  gate: undefined,
  run: undefined,
  proof: undefined,
  report: undefined,
  artifact: undefined,
  annotations: undefined,
  workflow: undefined,
  gateFinishedSeenMs: undefined,
  wanted: pullNumber === undefined ? "push" : "pull_request",
  checks: [],
  proofs: [],
  otherBundles: [],
});

export type VerdictClock = {
  readonly startedMs: number;
  readonly nowMs: number;
  readonly maxMs: number;
  readonly startMs: number;
  readonly proofMs: number;
};

export type Cause = {
  readonly what: string;
  readonly error: string;
  readonly reproduce: string | undefined;
  readonly evidence: string | undefined;
  readonly also?: string;
};

export type VerdictTimeline = {
  readonly startsAt: string;
  readonly startsFrom: "push" | "re-run" | "run-created";
  readonly verdictAt: string;
  readonly seconds: number;
  readonly limitSeconds: number;
  readonly late: boolean;
};

export type PendingAdmission = {
  readonly total: number;
  readonly harness: number;
  readonly tests: number;
  readonly hosted: number;
  readonly journeys: number;
  readonly examples: ReadonlyArray<string>;
};

export type Verdict = {
  readonly outcome: VerdictOutcome;
  readonly exitCode: number;
  readonly sha: string;
  readonly pull: number | undefined;
  readonly headline: string;
  readonly run: string | undefined;
  readonly attempt: number | undefined;
  readonly event: RunEvent;
  readonly proof: string | undefined;
  readonly timeline: VerdictTimeline | undefined;
  readonly causes: ReadonlyArray<Cause>;
  readonly pendingAdmission: PendingAdmission | undefined;
  readonly notes: ReadonlyArray<string>;
  readonly next: string;
};

export type VerdictStep =
  | { readonly step: "wait"; readonly waitingFor: string }
  | {
      readonly step: "read";
      readonly what: "run" | "report" | "artifact" | "annotations" | "why-not-started";
    }
  | { readonly step: "decided"; readonly verdict: Verdict };

export const short = (sha: string) => sha.slice(0, 10);

const firstLine = (text: string | undefined) =>
  (text ?? "")
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0) ?? "";

const lastLine = (text: string | undefined) =>
  (text ?? "")
    .split("\n")
    .map((line) => line.trim())
    .findLast((line) => line.length > 0) ?? "";

const clip = (text: string, limit = 240) =>
  text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;

export const resumeCommand = (
  asked: string,
  pull: number | undefined,
  maxSeconds: number,
  event: RunEvent = pull === undefined ? "push" : "pull_request",
) =>
  `bun run ci verdict --sha ${asked}${pull === undefined ? "" : ` --pr ${pull}`}${event === "push" ? " --event push" : ""}${maxSeconds === verdictWaiting.maxSeconds ? "" : ` --max ${maxSeconds}`}`;

export const bundleOf = (targetUrl: string) => {
  const prefix = `${proofStoreOrigin}/b/`;
  if (!targetUrl.startsWith(prefix)) return undefined;
  const token = targetUrl.slice(prefix.length).replace(/\/$/u, "");
  return Schema.is(BundleToken)(token)
    ? { viewer: `${prefix}${token}/`, manifest: `${prefix}${token}/manifest.json` }
    : undefined;
};

export const runIdOf = (url: string) => /\/actions\/runs\/(\d+)/u.exec(url)?.[1];

const stepPassed = (step: StepResult) =>
  step.outcome === "passed" || (step.outcome === "reused" && step.reusedOutcome === "passed");

const stepBlocks = (step: StepResult) => step.blocking !== false;

const admissionOpen = (admission: AdmissionResult) =>
  admission.state !== "reused" && admission.state !== "admitted";

const journeyRunsOnHead = (report: GateReport) =>
  (report.journeys ?? []).filter((run) => run.side === "after");

const headJourneyStepId = (run: JourneySideRun) => `journeys-after-${run.shard}`;

export const replayOne = (replay: string, journey: string, file: string) =>
  replay
    .replace(/JOURNEY_ONLY=\S+/u, `JOURNEY_ONLY=${journey}`)
    .split(" ")
    .filter((part) => !/^journeys\/\S+\.journey\.ts$/u.test(part) || part === file)
    .join(" ");

export const causesShown = 20;

export type ReportSource = {
  readonly report: GateReport;
  readonly runUrl: string;
  readonly bundle: { readonly manifest: ProofManifest; readonly viewer: string } | undefined;
};

const evidenceOf = (source: ReportSource, journey: string, checkpoint: string | undefined) => {
  if (source.bundle === undefined) return `run ${source.runUrl}`;
  const { manifest, viewer } = source.bundle;
  const items = manifest.evidence.filter((item) => item.id.startsWith(`${journey}.`));
  const item =
    items.find((candidate) => candidate.id === `${journey}.${checkpoint ?? ""}`) ?? items[0];
  const file = item?.files[0]?.path;
  if (item === undefined || file === undefined) return `proof page ${viewer}`;
  return `proof page ${viewer} · bundle path ${file.slice(0, file.lastIndexOf("/") + 1)}`;
};

export const causesOf = (
  source: ReportSource,
): { readonly causes: ReadonlyArray<Cause>; readonly pending: PendingAdmission | undefined } => {
  const { report, runUrl } = source;
  const causes: Array<Cause> = [];
  const failedJourneys = journeyRunsOnHead(report).flatMap((run) =>
    run.outcomes
      .filter((outcome) => outcome.status !== "passed")
      .map((outcome) => ({ run, outcome })),
  );
  const coveredSteps = new Set(failedJourneys.map(({ run }) => headJourneyStepId(run)));
  const tests = report.tests;
  if (tests !== undefined && (tests.failures.length > 0 || tests.breaches.length > 0))
    coveredSteps.add("test");
  for (const step of report.steps.filter(
    (candidate) => !stepPassed(candidate) && stepBlocks(candidate),
  )) {
    if (coveredSteps.has(step.id)) continue;
    const reused =
      step.outcome === "reused" && step.reusedFrom !== undefined
        ? ` (these inputs already failed at ${short(step.reusedFrom.commit)})`
        : "";
    causes.push({
      what: `step ${step.title}${step.outcome === "not-run" ? " did not run" : " failed"}${reused}`,
      error: clip(firstLine(step.next) || lastLine(step.tail) || step.outcome),
      reproduce: step.reproduce === "" ? undefined : step.reproduce,
      evidence:
        step.log === undefined
          ? `run ${runUrl}`
          : `${step.log} in the run's gate artifacts, ${runUrl}`,
    });
  }
  for (const failure of tests?.failures ?? [])
    causes.push({
      what: `test ${failure.file} › ${failure.name}`,
      error: clip(firstLine(failure.errors[0])),
      reproduce: failure.replay,
      evidence: undefined,
      ...(failure.change === undefined ? {} : { also: failure.change }),
    });
  for (const breach of tests?.breaches ?? [])
    causes.push({
      what: "test run breached a rule",
      error: clip(firstLine(breach)),
      reproduce: tests?.replay,
      evidence: undefined,
    });
  for (const { run, outcome } of failedJourneys.filter(
    ({ outcome }) => outcome.status === "failed",
  ))
    causes.push({
      what: `journey ${outcome.journey} on head failed${outcome.failedAt === undefined ? "" : ` at checkpoint ${outcome.failedAt}`}`,
      error: clip(firstLine(outcome.detail) || outcome.status),
      reproduce: replayOne(run.replay, outcome.journey, outcome.file),
      evidence: evidenceOf(source, outcome.journey, outcome.failedAt),
    });
  for (const run of journeyRunsOnHead(report)) {
    const unrun = run.outcomes.filter((outcome) => outcome.status === "not-run");
    const first = unrun[0];
    if (first === undefined) continue;
    const step = report.steps.find((candidate) => candidate.id === headJourneyStepId(run));
    causes.push({
      what: `${unrun.length} journey${unrun.length === 1 ? "" : "s"} on head machine ${run.shard} did not run (${unrun
        .slice(0, 3)
        .map((outcome) => outcome.journey)
        .join(", ")}${unrun.length > 3 ? ", …" : ""}); the command replays the first`,
      error: clip(
        [firstLine(first.detail) || "no result", lastLine(step?.tail)]
          .filter((part, index, parts) => part !== "" && parts.indexOf(part) === index)
          .join("; the machine's log ends: "),
      ),
      reproduce: replayOne(run.replay, first.journey, first.file),
      evidence: `run ${runUrl}`,
    });
  }
  const admissions = report.admissions ?? [];
  for (const admission of admissions.filter(
    (candidate) => admissionOpen(candidate) && candidate.state !== "pending",
  ))
    causes.push({
      what: `admission of ${admission.kind} ${admission.journey === undefined ? admission.file : `journey ${admission.journey}`} ${admission.state === "unfinishable" ? "cannot finish" : "failed"}`,
      error: clip(firstLine(admission.detail) || admission.state),
      reproduce: admission.reproduce,
      evidence: `run ${runUrl}`,
    });
  const pending = admissions.filter((admission) => admission.state === "pending");
  const harness = pending.filter((admission) => admission.file.startsWith("harness:"));
  const pendingAdmission =
    pending.length === 0
      ? undefined
      : {
          total: pending.length,
          harness: harness.length,
          tests: pending.filter(
            (admission) => admission.kind === "tests" && !harness.includes(admission),
          ).length,
          hosted: pending.filter(
            (admission) => admission.kind === "hosted" && !harness.includes(admission),
          ).length,
          journeys: pending.filter(
            (admission) => admission.kind === "journeys" && !harness.includes(admission),
          ).length,
          examples: pending
            .filter((admission) => !harness.includes(admission))
            .slice(0, 3)
            .map((admission) =>
              admission.journey === undefined ? admission.file : `journey ${admission.journey}`,
            ),
        };
  return { causes, pending: pendingAdmission };
};

const gateAnnotationTitle = /^(gate: |test )/u;

export const causesOfAnnotations = (
  annotations: ReadonlyArray<Annotation>,
  runUrl: string | undefined,
): ReadonlyArray<Cause> =>
  annotations
    .filter(
      (annotation) => annotation.level === "failure" && gateAnnotationTitle.test(annotation.title),
    )
    .map((annotation) => {
      const lines = annotation.message.split("\n");
      const replay = lines.find((line) => line.startsWith("replay: "));
      return {
        what: annotation.title.replace(/^gate: /u, "step "),
        error: clip(firstLine(annotation.message)),
        reproduce: replay?.slice("replay: ".length),
        evidence: runUrl === undefined ? undefined : `run ${runUrl}`,
      };
    });

export const noVerdictTitles = {
  unreadable: "No verdict",
  notRun: "No verdict: machines did not run",
} as const;

export const notRunNext =
  'the machines that did not run have to run: push a new head, or ask the owner to choose "re-run failed jobs" on this run; no test ran on those machines, so that is not a re-run of a failed test';

export const notRunSummaryOf = (message: string) => {
  const afterCommit = message.replace(/^No verdict for [0-9a-f]+: /u, "");
  const end = afterCommit.indexOf(". ");
  return end === -1 ? afterCommit : afterCommit.slice(0, end);
};

export const noVerdictIn = (annotations: ReadonlyArray<Annotation>) =>
  annotations.find(
    (annotation) =>
      annotation.level === "failure" &&
      (annotation.title === noVerdictTitles.unreadable ||
        annotation.title === noVerdictTitles.notRun ||
        annotation.message.startsWith("Unable to download artifact")),
  );

const secondsBetween = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / 1000);

export const timelineOf = (
  report: GateReport | undefined,
  run: RunFacts | undefined,
  gate: GateCheck,
): VerdictTimeline | undefined => {
  const limitSeconds = pullRequestVerdictDuration.maxMinutes * 60;
  const clock = report?.timeline?.clock;
  const rerun =
    clock === undefined && run !== undefined && run.attempt > 1 ? run.startedAt : undefined;
  const pushedAt = report?.timeline?.pushedAt;
  const startsAt =
    clock?.startedAt ??
    rerun ??
    (run !== undefined && run.attempt > 1 ? undefined : pushedAt) ??
    run?.createdAt;
  const verdictAt = gate.completedAt ?? undefined;
  if (startsAt === undefined || verdictAt === undefined) return undefined;
  const seconds = secondsBetween(startsAt, verdictAt);
  return {
    startsAt,
    startsFrom:
      clock !== undefined
        ? clock.from
        : rerun !== undefined
          ? "re-run"
          : pushedAt === undefined
            ? "run-created"
            : "push",
    verdictAt,
    seconds,
    limitSeconds,
    late: seconds > limitSeconds,
  };
};

const notStartedReasons = (facts: VerdictFacts) => {
  const reasons: Array<string> = [];
  const pull = facts.pull;
  if (facts.workflow !== undefined && !facts.workflow.present)
    reasons.push(
      `the gate's workflow (.github/workflows/${gateWorkflowFile}) is not on this commit, so GitHub has nothing to run`,
    );
  if (pull === undefined)
    reasons.push(
      "no open pull request has this commit as its head; the gate runs for pull requests, and on pushes only to main",
    );
  else {
    if (pull.state !== "open")
      reasons.push(`pull request #${pull.number} is ${pull.merged ? "merged" : "closed"}`);
    if (pull.mergeable === false || pull.mergeableState === "dirty")
      reasons.push(
        `pull request #${pull.number} conflicts with its base; GitHub runs no pull_request workflow until the conflict is resolved`,
      );
    if (pull.draft && facts.workflow?.mentionsDrafts === true)
      reasons.push(
        `pull request #${pull.number} is a draft and the gate's workflow names drafts in its filter`,
      );
    if (pull.mergeable === null && pull.state === "open")
      reasons.push(
        "GitHub has not yet worked out whether the pull request conflicts with its base",
      );
  }
  if (reasons.length === 0)
    reasons.push(
      "GitHub created no gate run for this commit and says nothing more; the gate starts on a pull request's opened, synchronize and reopened events",
    );
  return reasons;
};

type Base = Pick<Verdict, "sha" | "pull" | "run" | "attempt" | "event" | "proof" | "timeline">;

const make = (
  outcome: VerdictOutcome,
  base: Base,
  fields: {
    readonly headline: string;
    readonly next: string;
    readonly causes?: ReadonlyArray<Cause>;
    readonly pendingAdmission?: PendingAdmission | undefined;
    readonly notes?: ReadonlyArray<string>;
  },
): VerdictStep => ({
  step: "decided",
  verdict: {
    outcome,
    exitCode: verdictExitCodes[outcome],
    ...base,
    headline: fields.headline,
    causes: fields.causes ?? [],
    pendingAdmission: fields.pendingAdmission,
    notes: fields.notes ?? [],
    next: fields.next,
  },
});

const finished = (status: ProofStatus | undefined) =>
  status !== undefined && status.state !== "pending";

export const belongsToAsked = (
  facts: VerdictFacts,
  head: string,
  runId: string | undefined,
): boolean =>
  head === facts.asked && (facts.gate?.runId === undefined || runId === facts.gate.runId);

export const usableStored = (facts: VerdictFacts) => {
  const stored = facts.report;
  if (stored === undefined || stored.read === "unusable") return undefined;
  const { manifest, report } = stored;
  if (!belongsToAsked(facts, manifest.commits.head, manifest.run.id)) return undefined;
  return {
    manifest,
    report:
      report !== undefined && belongsToAsked(facts, report.commits.head, report.run?.id)
        ? report
        : undefined,
  };
};

const usableArtifact = (facts: VerdictFacts) => {
  const artifact = facts.artifact;
  if (artifact === undefined || artifact.read === "unusable") return undefined;
  const report = artifact.report;
  return belongsToAsked(facts, report.commits.head, report.run?.id) ? report : undefined;
};

export const artifactMismatch = (facts: VerdictFacts) => {
  const artifact = facts.artifact;
  if (artifact === undefined) return undefined;
  if (artifact.read === "unusable") return artifact.why;
  return usableArtifact(facts) === undefined
    ? `the run's ${gateReportArtifact} artifact is for ${short(artifact.report.commits.head)}, run ${artifact.report.run?.id ?? "unknown"}, not this commit's gate run, so it is not read`
    : undefined;
};

export const manifestMismatch = (facts: VerdictFacts) => {
  const report = facts.report;
  if (report === undefined) return undefined;
  if (report.read === "unusable") return report.why;
  if (report.manifest.commits.head !== facts.asked)
    return `the stored report is for ${short(report.manifest.commits.head)}, not ${short(facts.asked)}, so it is not read`;
  if (facts.gate?.runId !== undefined && report.manifest.run.id !== facts.gate.runId)
    return `the stored report is from run ${report.manifest.run.id}, not the gate's run ${facts.gate.runId}, so it is not read`;
  if (report.report === undefined)
    return "the stored proof names no gate report file, so no cause is read from the store";
  return undefined;
};

export const decide = (
  gathered: VerdictFacts,
  clock: VerdictClock,
  maxSeconds: number,
): VerdictStep => {
  const facts = ofAskedRun(gathered);
  const { asked, pull, gate } = facts;
  const pullNumber = pull?.number ?? facts.pullNumber;
  const moved =
    pull !== undefined &&
    pull.state === "open" &&
    pull.head !== asked &&
    !facts.olderHeads.includes(pull.head);
  const deadline = clock.startedMs + clock.maxMs;
  const pastDeadline = clock.nowMs >= deadline;
  const listed = facts.runs.find((candidate) => candidate.id === gate?.runId) ?? facts.runs[0];
  const run = facts.run?.headSha === asked ? facts.run : listed;
  const proofBundle =
    facts.proof !== undefined && finished(facts.proof)
      ? bundleOf(facts.proof.targetUrl)
      : undefined;
  const base: Base = {
    sha: asked,
    pull: pullNumber,
    run: run?.url ?? (gate === undefined ? undefined : gate.url),
    attempt: facts.run?.headSha === asked ? facts.run.attempt : undefined,
    event: facts.wanted,
    proof: proofBundle?.viewer,
    timeline: gate === undefined ? undefined : timelineOf(undefined, run, gate),
  };
  const resume = resumeCommand(asked, pullNumber, maxSeconds, facts.wanted);
  const newer = (head: string) =>
    `bun run ci verdict --sha ${head}${pullNumber === undefined ? "" : ` --pr ${pullNumber}`}`;

  if (gate === undefined || gate.status !== "completed") {
    if (moved)
      return make(
        "superseded",
        { ...base, timeline: undefined },
        {
          headline: `SUPERSEDED: ${short(asked)} is no longer the head of #${pullNumber} (now ${short(pull.head)}); its gate run is cancelled or will be, and no verdict for it is coming`,
          next: `wait for the new head: ${newer(pull.head)}`,
        },
      );
    const nothing = gate === undefined && facts.runs.length === 0 && facts.proof === undefined;
    if (nothing && clock.nowMs - clock.startedMs >= clock.startMs) {
      if (facts.workflow === undefined) return { step: "read", what: "why-not-started" };
      return make("not-started", base, {
        headline: `NOT STARTED: no gate run exists for ${short(asked)} after ${Math.round((clock.nowMs - clock.startedMs) / 1000)} s`,
        notes: notStartedReasons(facts).map((reason) => `why: ${reason}`),
        next: "remove the cause above and push again; if none is named, ask the owner, since GitHub gives no reason",
      });
    }
    const waitingFor =
      gate !== undefined
        ? `the gate job (${gate.status})`
        : facts.runs.length > 0 || facts.proof !== undefined
          ? "the gate job: the run's step jobs are still working"
          : "GitHub to start a gate run";
    if (pastDeadline)
      return make("gave-up", base, {
        headline: `GAVE UP after ${Math.round(clock.maxMs / 1000)} s waiting for ${waitingFor} on ${short(asked)}`,
        next: `resume with: ${resume}`,
      });
    return { step: "wait", waitingFor };
  }

  if (gate.runId !== undefined && facts.run === undefined) return { step: "read", what: "run" };

  const notHead =
    moved && pull !== undefined
      ? [
          `this verdict is for ${short(asked)}; the head of #${pullNumber} is now ${short(pull.head)} (${newer(pull.head)})`,
        ]
      : [];
  const runCancelled = facts.run?.headSha === asked && facts.run.conclusion === "cancelled";
  if (gate.conclusion === "cancelled" || (runCancelled && gate.conclusion !== "success"))
    return make(
      "superseded",
      { ...base, timeline: undefined },
      {
        headline: moved
          ? `SUPERSEDED: the gate run for ${short(asked)} was cancelled by a newer push to #${pullNumber} (now ${short(pull.head)}); its gate ${gate.conclusion === "cancelled" ? "was cancelled" : "failed only because its jobs were cut short"}`
          : `SUPERSEDED: the gate run for ${short(asked)} was cancelled before its verdict stood, and no newer push is visible`,
        next: moved
          ? `wait for the new head: ${newer(pull.head)}`
          : "nothing was judged; ask the owner to re-run the run, since no newer push replaced it",
      },
    );
  if (gate.conclusion !== "success" && gate.conclusion !== "failure")
    return make("no-verdict", base, {
      headline: `NO VERDICT for ${short(asked)}: the gate job ended as ${gate.conclusion ?? "unknown"}, so nothing was judged`,
      notes: notHead,
      next: "this is neither a pass nor a fail; ask the owner to re-run the gate job",
    });

  const proofSettling =
    !finished(facts.proof) &&
    (gate.completedAt === null ||
      clock.nowMs - Date.parse(gate.completedAt) <
        clock.proofMs + verdictWaiting.clockSkewSeconds * 1000) &&
    (facts.gateFinishedSeenMs === undefined ||
      clock.nowMs - facts.gateFinishedSeenMs < clock.proofMs) &&
    !pastDeadline;
  if (proofSettling) return { step: "wait", waitingFor: "the proof job to post its status" };
  if (proofBundle !== undefined && facts.report === undefined)
    return { step: "read", what: "report" };
  const stored = usableStored(facts);
  const manifest = stored?.manifest;
  const storedGate = stored?.report;
  if (gate.conclusion === "failure" && facts.annotations === undefined)
    return { step: "read", what: "annotations" };
  const noVerdict =
    gate.conclusion === "failure" ? noVerdictIn(facts.annotations ?? []) : undefined;
  if (
    gate.conclusion === "failure" &&
    noVerdict === undefined &&
    storedGate === undefined &&
    facts.artifact === undefined
  )
    return { step: "read", what: "artifact" };
  const artifact = storedGate === undefined ? usableArtifact(facts) : undefined;

  const timeline = timelineOf(storedGate ?? artifact, run, gate);
  const withTimeline = { ...base, timeline };
  const notes = [...notHead];
  const mismatch = manifestMismatch(facts);
  if (mismatch !== undefined) notes.push(mismatch);
  const review = manifest === undefined ? [] : ownerReviewReasons(manifest);
  if (review.length > 0) notes.push(`needs its owner's review: ${review.join("; and ")}`);
  if (facts.proof === undefined || facts.proof.state === "pending")
    notes.push(
      "the proof status is still pending: the proof job did not post a result, so the verdict comes from the gate job alone",
    );
  else if (proofBundle === undefined)
    notes.push(
      `the proof was not stored, so there is no stored report to read; its status reads "${clip(facts.proof.description, 160)}"`,
    );
  if (timeline?.late === true)
    notes.push(
      `LATE: the verdict took ${timeline.seconds} s, over the ${timeline.limitSeconds} s requirement; that is a gate defect, not normal`,
    );
  const proofSays =
    facts.proof !== undefined && finished(facts.proof) ? facts.proof.description : "";
  const inconclusive = manifest?.verdict === "inconclusive" || /Inconclusive/u.test(proofSays);

  if (gate.conclusion === "success") {
    if (storedGate !== undefined && storedGate.verdict !== "pass")
      notes.push(
        `the stored report's verdict is ${storedGate.verdict}, but the gate job passed; the gate job is the required result`,
      );
    if (inconclusive)
      return make("inconclusive", withTimeline, {
        headline: `INCONCLUSIVE: the gate passed ${short(asked)}, but the proof needs its owner's review (${clip(proofSays.replace(/^Not stored: /u, "") || "the stored proof is inconclusive", 160)})`,
        notes,
        next: "a person who owns the proof code reviews the proof page; nothing in the change needs fixing for this",
      });
    return make("pass", withTimeline, {
      headline: `PASS: the gate passed ${short(asked)}`,
      notes,
      next: "nothing; this commit has its verdict",
    });
  }

  if (noVerdict !== undefined && storedGate !== undefined)
    notes.push(
      `the gate job gave no verdict, yet the proof job read the same results and stored a report whose verdict is ${storedGate.verdict}; the gate job is the required result`,
    );
  if (noVerdict !== undefined && noVerdict.title === noVerdictTitles.notRun)
    return make("no-verdict", withTimeline, {
      headline: `NO VERDICT for ${short(asked)}: ${clip(notRunSummaryOf(noVerdict.message), 200)}; nothing was judged`,
      notes: [...notes, clip(noVerdict.message, 1000)],
      next: `this is neither a pass nor a fail and not a reason to change code; ${notRunNext}`,
    });
  if (noVerdict !== undefined)
    return make("no-verdict", withTimeline, {
      headline: `NO VERDICT for ${short(asked)}: the gate could not read its own results (${clip(firstLine(noVerdict.message), 120)}); nothing was judged`,
      notes,
      next: "this is neither a pass nor a fail and not a reason to change code; ask the owner to re-run the gate job, which judges the stored results again",
    });

  if (proofBundle !== undefined && /Inconclusive/u.test(proofSays))
    notes.push(
      `the proof status reads "${clip(proofSays, 120)}", but the gate failed; the gate job is the required result`,
    );
  if (storedGate !== undefined && storedGate.verdict !== "fail")
    notes.push(
      `the stored report's verdict is ${storedGate.verdict}, but the gate job failed; the gate job is the required result`,
    );

  const fromArtifact = artifactMismatch(facts);
  if (fromArtifact !== undefined) notes.push(fromArtifact);
  if (artifact !== undefined)
    notes.push(
      `this verdict's causes come from the run's ${gateReportArtifact} artifact, the gate job's own report, because ${proofBundle === undefined ? "the proof was not stored" : "the stored proof's report could not be read"}`,
    );
  const source: ReportSource | undefined =
    storedGate !== undefined && manifest !== undefined
      ? {
          report: storedGate,
          runUrl: manifest.run.url,
          bundle: proofBundle === undefined ? undefined : { manifest, viewer: proofBundle.viewer },
        }
      : artifact !== undefined
        ? { report: artifact, runUrl: run?.url ?? gate.url, bundle: undefined }
        : undefined;
  const runPage = run?.url ?? gate.url;
  const unreadable = (headline: string) =>
    make("no-verdict", withTimeline, {
      headline,
      notes,
      next: `nothing here says the code is at fault; open the run (${runPage}) and tell the owner`,
    });
  if (source !== undefined) {
    const { causes, pending } = causesOf(source);
    if (causes.length === 0 && pending === undefined)
      return unreadable(
        `NO READABLE VERDICT for ${short(asked)}: the gate job failed, but its report names nothing that failed`,
      );
    if (causes.length === 0 && pending !== undefined)
      return make("admission-pending", withTimeline, {
        headline: `FAIL, ADMISSION ONLY: every check, test and journey passed ${short(asked)}; the gate fails only because ${pending.total} admission${pending.total === 1 ? " is" : "s are"} still pending`,
        pendingAdmission: pending,
        notes,
        next: 'the code is not at fault; do not change it for this. Admission continues on the next push, or when the owner chooses "re-run all jobs"',
      });
    return make("fail", withTimeline, {
      headline: `FAIL: the gate failed ${short(asked)}: ${causes.length} cause${causes.length === 1 ? "" : "s"}${pending === undefined ? "" : `, and ${pending.total} admission${pending.total === 1 ? "" : "s"} pending`}`,
      causes,
      pendingAdmission: pending,
      notes,
      next: "reproduce each cause with its command, fix it, push, and run this again for the new commit",
    });
  }

  const annotated = causesOfAnnotations(facts.annotations ?? [], run?.url);
  if (annotated.length === 0)
    return unreadable(
      `NO READABLE VERDICT for ${short(asked)}: the gate job failed, but no stored report, run artifact or annotation says why`,
    );
  notes.push(
    "these causes come from the gate job's annotations, because no stored report or run artifact could be read; the failing test or journey, its checkpoint and its replay command are in the gate job's log",
  );
  return make("fail", withTimeline, {
    headline: `FAIL: the gate failed ${short(asked)}: ${annotated.length} cause${annotated.length === 1 ? "" : "s"}, from the gate job's annotations`,
    causes: annotated,
    notes,
    next: "reproduce each cause with its command, fix it, push, and run this again for the new commit",
  });
};

const at = (iso: string) => iso.replace(/\.\d+Z$/u, "Z").replace("T", " ");

export const renderTimeline = (timeline: VerdictTimeline) =>
  `timeline: ${timeline.startsFrom === "push" ? "pushed" : timeline.startsFrom === "re-run" ? "re-run started" : "run created"} ${at(timeline.startsAt)} → verdict ${at(timeline.verdictAt)}: ${timeline.seconds} s (requirement: under ${timeline.limitSeconds} s${timeline.startsFrom === "push" ? "" : timeline.startsFrom === "re-run" ? "; this attempt is a re-run, so its clock starts when it was asked for, and the commit's verdict time on the scoreboard stays its first attempt's" : "; no record gives the push time, and the run is created about 3 s after the push"})`;

export const renderVerdict = (verdict: Verdict) => {
  const lines = [verdict.headline];
  const where = [
    `commit ${verdict.sha}`,
    ...(verdict.pull === undefined ? [] : [`pull request #${verdict.pull}`]),
    ...(verdict.run === undefined
      ? []
      : [
          `run ${verdict.run} (${verdict.event === "push" ? "push run" : "pull request run"}${verdict.attempt === undefined || verdict.attempt === 1 ? "" : `, attempt ${verdict.attempt}`})`,
        ]),
  ];
  lines.push(`  ${where.join(" · ")}`);
  if (verdict.timeline !== undefined) lines.push(`  ${renderTimeline(verdict.timeline)}`);
  if (verdict.proof !== undefined) lines.push(`  proof: ${verdict.proof}`);
  for (const cause of verdict.causes.slice(0, causesShown)) {
    lines.push(`✗ ${cause.what}: ${cause.error}`);
    if (cause.reproduce !== undefined) lines.push(`    reproduce: ${cause.reproduce}`);
    if (cause.evidence !== undefined) lines.push(`    evidence: ${cause.evidence}`);
    if (cause.also !== undefined) lines.push(`    also: ${cause.also}`);
  }
  if (verdict.causes.length > causesShown)
    lines.push(
      `… and ${verdict.causes.length - causesShown} more causes, listed with --json and on the proof page`,
    );
  const pending = verdict.pendingAdmission;
  if (pending !== undefined) {
    const parts = [
      [pending.harness, "harness check"],
      [pending.tests, "test file"],
      [pending.hosted, "hosted test file"],
      [pending.journeys, "journey"],
    ] as const;
    lines.push(
      `… awaiting admission: ${parts
        .filter(([count]) => count > 0)
        .map(([count, what]) => `${count} ${what}${count === 1 ? "" : "s"}`)
        .join(
          ", ",
        )}${pending.examples.length === 0 ? "" : ` (e.g. ${pending.examples.join(", ")})`}; this is not a failure of the code`,
    );
  }
  for (const note of verdict.notes) lines.push(`note: ${note}`);
  lines.push(`next: ${verdict.next}`);
  return lines.join("\n");
};

const headOutcomes = (report: GateReport) =>
  (report.journeys ?? [])
    .filter((run) => run.side === "after")
    .flatMap((run) => run.outcomes.map((outcome) => ({ run, outcome })));

export const otherRunNotes = (input: {
  readonly causes: ReadonlyArray<Cause>;
  readonly judged: GateReport;
  readonly other: GateReport;
  readonly otherRun: { readonly id: string; readonly event: string; readonly url: string };
  readonly otherAt: string;
}): ReadonlyArray<Cause> => {
  const judged = new Map(
    headOutcomes(input.judged).map(({ run, outcome }) => [outcome.journey, run]),
  );
  return input.causes.map((cause) => {
    const journey = /^journey (\S+) on head failed/u.exec(cause.what)?.[1];
    if (journey === undefined) return cause;
    const mine = judged.get(journey);
    const theirs = headOutcomes(input.other).find(({ outcome }) => outcome.journey === journey);
    if (
      mine === undefined ||
      theirs === undefined ||
      theirs.outcome.status !== "passed" ||
      theirs.run.commit !== mine.commit ||
      input.other.tree !== input.judged.tree
    )
      return cause;
    return {
      ...cause,
      also: `the same commit passed ${journey} on its other run, the ${input.otherRun.event === "push" ? "push" : "pull request"} run ${input.otherRun.id} at ${input.otherAt}, with the same product and journey code: two results for the same inputs, so it is flaky until shown otherwise, and the scoreboard counts it (${input.otherRun.url})`,
    };
  });
};
