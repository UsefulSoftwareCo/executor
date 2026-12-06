import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  StepId,
  type AdmissionResult,
  type GateReport,
  type JourneySideRun,
  type StepResult,
} from "../src/contracts/gate.ts";
import { CommitSha, type ProofManifest } from "../src/contracts/proof-manifest.ts";
import { proofStoreOrigin } from "../src/contracts/proof-store.ts";
import {
  afterFailure,
  causesShown,
  decide,
  noFacts,
  noVerdictTitles,
  notRunNext,
  ofAskedRun,
  storedGateReport,
  renderVerdict,
  timelineOf,
  otherRunNotes,
  verdictExitCodes,
  type Annotation,
  type Cause,
  type GithubAnswer,
  type Outage,
  type GateCheck,
  type ProofStatus,
  type StoredReport,
  type VerdictClock,
  type VerdictFacts,
  type VerdictOutcome,
  type VerdictStep,
} from "../src/contracts/verdict.ts";
import { noVerdictMessage } from "../src/implementation/gate/no-verdict.ts";
import { noVerdictStatusOf, renderNoVerdictComment } from "../src/implementation/proof-comment.ts";
import { lateCause } from "../src/implementation/gate/report.ts";
import { artifactReportOf } from "../src/implementation/verdict.ts";
import { testChangeRelation } from "../src/implementation/gate/change-relation.ts";
import { GateReportJson } from "../src/contracts/gate.ts";
import { adapt } from "../src/implementation/scoreboard/adapters.ts";
import declarations from "./verdict-rules.verifies.ts";

const asked = "1a".repeat(20);
const older = "2b".repeat(20);
const newer = "3c".repeat(20);
const base = "4d".repeat(20);
const pullNumber = 7;
const runId = "1001";
const otherRunId = "1002";
const runUrl = (id: string) => `https://forge.invalid/o/r/actions/runs/${id}`;
const viewer = `${proofStoreOrigin}/b/${"x".repeat(43)}/`;
const zeros = "0".repeat(64);
const startedMs = 1_800_000_000_000;
const isoOf = (ms: number) => {
  const seconds = Math.floor(ms / 1000);
  const day = Math.floor(seconds / 86_400);
  const rest = seconds - day * 86_400;
  const pad = (value: number) => String(value).padStart(2, "0");
  return `2027-01-${pad(1 + (day % 28))}T${pad(Math.floor(rest / 3600))}:${pad(Math.floor((rest % 3600) / 60))}:${pad(rest % 60)}Z`;
};

const index = (size: number) =>
  Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: size - 1 }));
const count = (maximum: number) => Schema.Int.check(Schema.isBetween({ minimum: 0, maximum }));

const step = (
  id: string,
  title: string,
  outcome: StepResult["outcome"],
  blocking = true,
): StepResult => ({
  id: Schema.decodeSync(StepId)(id),
  title,
  group: "checks",
  outcome,
  startedAtMs: 0,
  durationMs: 1000,
  inputs: { key: "k", fineKey: "f", fineWouldReuse: false },
  reproduce: `bun run ${id}`,
  next: `${title} broke here`,
  ...(blocking ? {} : { blocking: false }),
});

const admission = (file: string, state: AdmissionResult["state"]): AdmissionResult => ({
  kind: "tests",
  file,
  key: "k",
  state,
  units: 12,
  done: state === "pending" ? 3 : 12,
  ranHere: 0,
  runningLater: 0,
  failedRuns: state === "failed" ? 1 : 0,
  reproduce: `bun run test:admission ${file}`,
  ...(state === "failed" ? { detail: "cell 2 part 0: expected 1 to be 2" } : {}),
});

const journeyRun = (
  side: "after" | "before",
  shard: number,
  failing: number,
  passing: number,
  unrun = 0,
): JourneySideRun => ({
  side,
  shard,
  commit: side === "after" ? asked : base,
  files: ["journeys/test/sample.journey.ts"],
  isolation: "namespace",
  buildMs: 1,
  runMs: 1,
  overlays: [],
  outcomes: [
    ...Array.from({ length: failing }, (_, position) => ({
      journey: `sample.broken-${side}-${position}`,
      file: "journeys/test/sample.journey.ts",
      status: "failed" as const,
      durationMs: 1,
      checkpoints: ["opened"],
      failedAt: "opened",
      detail: "the tree differed\nRecorded (-) against this run (+)",
    })),
    ...Array.from({ length: unrun }, (_, position) => ({
      journey: `sample.unrun-${side}-${shard}-${position}`,
      file: "journeys/test/sample.journey.ts",
      status: "not-run" as const,
      durationMs: 0,
      checkpoints: [],
      detail: "the journey left no result",
    })),
    ...Array.from({ length: passing }, (_, position) => ({
      journey: `sample.fine-${side}-${position}`,
      file: "journeys/test/sample.journey.ts",
      status: "passed" as const,
      durationMs: 1,
      checkpoints: ["opened"],
    })),
  ],
  replay: `JOURNEY_ONLY=sample LAB_SEED=5 bun run journeys journeys/test/sample.journey.ts`,
});

type ReportShape = {
  readonly blockingFailures: number;
  readonly nonBlockingFailures: number;
  readonly testFailures: number;
  readonly headJourneyFailures: number;
  readonly baseJourneyFailures: number;
  readonly passingJourneys: number;
  readonly failedAdmissions: number;
  readonly pendingAdmissions: number;
  readonly notRunJourneys?: number;
  readonly marker?: string;
  readonly head?: string;
  readonly run?: string;
  readonly pushedAt?: string;
};

const emptyShape: ReportShape = {
  blockingFailures: 0,
  nonBlockingFailures: 0,
  testFailures: 0,
  headJourneyFailures: 0,
  baseJourneyFailures: 0,
  passingJourneys: 0,
  failedAdmissions: 0,
  pendingAdmissions: 0,
};

const reportOf = (shape: ReportShape, verdict: "pass" | "fail"): GateReport => ({
  schema: "executor-gate/v1",
  commits: { head: shape.head ?? asked, base, tested: asked },
  tree: base,
  run: {
    forge: "github",
    id: shape.run ?? runId,
    attempt: 1,
    url: runUrl(shape.run ?? runId),
    event: "pull_request",
    ref: `refs/pull/${pullNumber}/merge`,
  },
  ...(shape.pushedAt === undefined
    ? {}
    : {
        timeline: {
          runCreatedAt: isoOf(startedMs - 197_000),
          headCommitAt: null,
          pushedAt: shape.pushedAt,
          readAt: isoOf(startedMs),
          jobs: [],
        },
      }),
  platform: { os: "linux", arch: "x64", node: "24", bun: "1", cpus: 16 },
  startedAt: isoOf(startedMs),
  totalMs: 1000,
  steps: [
    step("lint", "lint", "passed"),
    ...Array.from({ length: shape.blockingFailures }, (_, position) =>
      step(`check-${position}`, shape.marker ?? `check ${position}`, "failed"),
    ),
    ...Array.from({ length: shape.nonBlockingFailures }, (_, position) =>
      step(`journeys-before-${position}`, `journeys on base, machine ${position}`, "failed", false),
    ),
    ...(shape.testFailures > 0 ? [step("test", "test", "failed")] : []),
    ...(shape.headJourneyFailures > 0
      ? [step("journeys-after-0", "journeys on head, machine 0", "failed")]
      : []),
    ...((shape.notRunJourneys ?? 0) > 0
      ? [step("journeys-after-1", "journeys on head, machine 1", "failed")]
      : []),
  ],
  tests: {
    seed: 9,
    timeZone: "UTC",
    locale: "C.UTF-8",
    passed: 40,
    failed: shape.testFailures,
    breaches: [],
    unhandledErrors: [],
    files: [],
    failures: Array.from({ length: shape.testFailures }, (_, position) => ({
      file: `lab/test/sample-${position}.test.ts`,
      name: `case ${position}`,
      errors: ["expected 1 to be 2\n  at sample"],
      replay: `LAB_SEED=9 bun run test lab/test/sample-${position}.test.ts`,
    })),
    replay: "LAB_SEED=9 bun run test",
  },
  admissions: [
    admission("lab/test/admitted.test.ts", "admitted"),
    ...Array.from({ length: shape.failedAdmissions }, (_, position) =>
      admission(`lab/test/flaky-${position}.test.ts`, "failed"),
    ),
    ...Array.from({ length: shape.pendingAdmissions }, (_, position) =>
      admission(`lab/test/new-${position}.test.ts`, "pending"),
    ),
  ],
  journeys: [
    journeyRun("after", 0, shape.headJourneyFailures, shape.passingJourneys),
    journeyRun("after", 1, 0, 0, shape.notRunJourneys ?? 0),
    journeyRun("before", 0, shape.baseJourneyFailures, shape.passingJourneys),
  ],
  proofCode: { touched: false, paths: [] },
  verdict,
});

const manifestOf = (
  report: GateReport,
  verdict: ProofManifest["verdict"],
  options: { readonly head?: string; readonly run?: string } = {},
): ProofManifest => ({
  schema: "executor-proof/v1",
  repository: "example/repository",
  subject: { _tag: "PullRequest", number: pullNumber },
  commits: {
    head: Schema.decodeSync(CommitSha)(options.head ?? asked),
    base: Schema.decodeSync(CommitSha)(base),
    tested: Schema.decodeSync(CommitSha)(asked),
  },
  run: {
    id: options.run ?? runId,
    attempt: 1,
    event: "pull_request",
    ref: `refs/pull/${pullNumber}/merge`,
    workflowRef: "example/repository/.github/workflows/proof.yml@refs/pull/7/merge",
    url: runUrl(options.run ?? runId),
  },
  builtAt: isoOf(startedMs),
  features: [],
  evidence: [],
  contractDiff: {
    root: "surface",
    base: Schema.decodeSync(CommitSha)(base),
    head: Schema.decodeSync(CommitSha)(asked),
    surfaces: [],
  },
  checks: [],
  timings: [],
  sizes: [],
  counts: { planned: 0, passed: 0, failed: 0, skipped: 0, notRun: 0, evidenceMissing: 0 },
  verdict,
  viewer: { path: "index.html", sha256: zeros, bytes: 1 },
  reports: {
    gate: { path: "gate-report.json", sha256: zeros, bytes: 1 },
    plan: { path: "gate-plan.json", sha256: zeros, bytes: 1 },
  },
});

const storedOf = (
  report: GateReport,
  verdict: ProofManifest["verdict"],
  options: { readonly head?: string; readonly run?: string } = {},
): StoredReport => ({ read: "manifest", manifest: manifestOf(report, verdict, options), report });

const completedGate = (conclusion: string, completedMs: number): GateCheck => ({
  status: "completed",
  conclusion,
  startedAt: isoOf(completedMs - 30_000),
  completedAt: isoOf(completedMs),
  runId,
  url: `${runUrl(runId)}/job/55`,
});

const proofStatus = (state: string, description: string, stored: boolean): ProofStatus => ({
  state,
  description,
  targetUrl: stored ? viewer : runUrl(runId),
  createdAt: isoOf(startedMs),
});

const runFacts = (conclusion: string | null) => ({
  id: runId,
  attempt: 1,
  event: "pull_request",
  headSha: asked,
  status: conclusion === null ? "in_progress" : "completed",
  conclusion,
  createdAt: isoOf(startedMs - 200_000),
  url: runUrl(runId),
});

const clockAt = (nowMs: number, maxSeconds = 540): VerdictClock => ({
  startedMs,
  nowMs,
  maxMs: maxSeconds * 1000,
  startMs: 60_000,
  proofMs: 60_000,
});

const gathered = (facts: VerdictFacts): VerdictFacts => ({
  ...facts,
  checks: facts.checks.length > 0 || facts.gate === undefined ? facts.checks : [facts.gate],
  proofs: facts.proofs.length > 0 || facts.proof === undefined ? facts.proofs : [facts.proof],
});

const settle = (facts: VerdictFacts, clock: VerdictClock, maxSeconds = 540): VerdictStep => {
  let current = gathered(facts);
  for (let reads = 0; reads < 6; reads += 1) {
    const next = decide(current, clock, maxSeconds);
    if (next.step !== "read") return next;
    if (next.what === "annotations") current = { ...current, annotations: [] };
    else if (next.what === "run")
      current = {
        ...current,
        run:
          current.runs.find((candidate) => candidate.id === ofAskedRun(current).gate?.runId) ??
          runFacts("success"),
      };
    else if (next.what === "artifact")
      current = { ...current, artifact: { read: "unusable", why: "not given" } };
    else if (next.what === "why-not-started")
      current = { ...current, workflow: { present: true, mentionsDrafts: false } };
    else current = { ...current, report: { read: "unusable", why: "not given" } };
  }
  return decide(current, clock, maxSeconds);
};

const decided = (next: VerdictStep) => {
  expect(next.step).toBe("decided");
  if (next.step !== "decided") throw new Error("not decided");
  return next.verdict;
};

const pullAt = (head: string) => ({
  number: pullNumber,
  head,
  state: "open",
  merged: false,
  draft: false,
  mergeable: true,
  mergeableState: "blocked",
});

const proofVariants = [
  "absent",
  "pending",
  "pass-stored",
  "inconclusive-stored",
  "fail-stored",
  "inconclusive-not-stored",
] as const;
const gateConclusions = ["success", "failure", "cancelled", "timed_out"] as const;

const stepAnnotation: Annotation = {
  level: "failure",
  title: "gate: typecheck",
  message: "Reproduce locally: bun run typecheck",
};

const noVerdictAnnotation: Annotation = {
  level: "failure",
  title: "No verdict",
  message: "The run's results could not be read, so nothing was judged. Re-run this job.",
};

tests(declarations, {
  "a-failure-that-does-not-follow-the-change-says-so": property(
    {
      dependsOn: Schema.Array(
        Schema.Array(Schema.Boolean).check(Schema.isBetweenLength(6, 6)),
      ).check(Schema.isBetweenLength(6, 6)),
      changedIn: Schema.Array(
        Schema.Int.check(Schema.isBetween({ minimum: -2, maximum: 5 })),
      ).check(Schema.isBetweenLength(0, 6)),
      testIn: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5 })),
      testFileChanged: Schema.Boolean,
      other: Schema.Literals(["passed same inputs", "passed other tree", "failed too", "none"]),
    },
    ({ dependsOn, changedIn, testIn, testFileChanged, other }) =>
      Effect.sync(() => {
        const dirs = Array.from({ length: 6 }, (_, index) => `packages/w${index}`);
        const closureOf = (start: number) => {
          const seen = new Set<number>([start]);
          const queue = [start];
          while (queue.length > 0) {
            const at = queue.pop()!;
            dependsOn[at]!.forEach((edge, to) => {
              if (edge && !seen.has(to)) {
                seen.add(to);
                queue.push(to);
              }
            });
          }
          return [...seen].toSorted((a, b) => a - b);
        };
        const workspaces = dirs.map((dir, index) => ({
          dir,
          closure: closureOf(index).map((at) => dirs[at]!),
        }));
        const file = `${dirs[testIn]}/test/a.test.ts`;
        const changedFiles = [
          ...new Set([
            ...changedIn.map((at) =>
              at === -1
                ? "bun.lock"
                : at === -2
                  ? ".github/workflows/proof.yml"
                  : `${dirs[at]}/src/x.ts`,
            ),
            ...(testFileChanged ? [file] : []),
          ]),
        ];
        const said = testChangeRelation({ file, changedFiles, workspaces });
        const touched = (at: number) => changedIn.includes(at);
        const deps = closureOf(testIn).filter((at) => at !== testIn && touched(at));
        if (testFileChanged) expect(said).toBeUndefined();
        else if (touched(testIn))
          expect(said).toContain(`this change touches ${dirs[testIn]}, the workspace of ${file}`);
        else if (deps.length > 0) {
          expect(said).toContain(`but ${dirs[testIn]} depends on`);
          for (const at of deps.slice(0, 3)) expect(said).toContain(dirs[at]!);
        } else if (changedIn.includes(-1) || changedIn.includes(-2)) {
          expect(said).toContain("outside every workspace (");
          if (changedIn.includes(-1)) expect(said).toContain("bun.lock");
          if (changedIn.includes(-2)) expect(said).toContain(".github/workflows/proof.yml");
          expect(said).not.toContain("flaky until shown otherwise");
        } else
          expect(said).toContain(
            "a failure that does not follow the change is flaky until shown otherwise",
          );
        const commit = "a".repeat(40);
        const reportOf = (status: "passed" | "failed", tree: string): GateReport => ({
          schema: "executor-gate/v1",
          commits: { head: commit, base: commit, tested: commit },
          tree,
          platform: { os: "linux", arch: "x64", node: "24", bun: "1", cpus: 16 },
          startedAt: "2026-11-27T06:40:00.000Z",
          totalMs: 1,
          steps: [],
          journeys: [
            {
              side: "after",
              shard: 0,
              commit,
              files: ["journeys/test/j.journey.ts"],
              isolation: "loopback-only namespace",
              buildMs: 1,
              runMs: 1,
              overlays: [],
              outcomes: [
                {
                  journey: "j.web",
                  file: "journeys/test/j.journey.ts",
                  status,
                  durationMs: 1,
                  checkpoints: [],
                },
              ],
              replay: "bun run journeys",
            },
          ],
          proofCode: { touched: false, paths: [] },
          verdict: status === "passed" ? "pass" : "fail",
        });
        const cause: Cause = {
          what: "journey j.web on head failed at checkpoint c",
          error: "mismatched",
          reproduce: "bun run journeys",
          evidence: undefined,
        };
        const judged = reportOf("failed", "t".repeat(40));
        const otherReport =
          other === "passed same inputs"
            ? reportOf("passed", "t".repeat(40))
            : other === "passed other tree"
              ? reportOf("passed", "u".repeat(40))
              : reportOf("failed", "t".repeat(40));
        const [noted] =
          other === "none"
            ? [cause]
            : otherRunNotes({
                causes: [cause],
                judged,
                other: otherReport,
                otherRun: {
                  id: "45953310616",
                  event: "pull_request",
                  url: "https://forge.invalid/runs/2",
                },
                otherAt: "2026-11-27T06:43:39.941Z",
              });
        if (other === "passed same inputs")
          expect(noted!.also).toBe(
            "the same commit passed j.web on its other run, the pull request run 45953310616 at 2026-11-27T06:43:39.941Z, with the same product and journey code: two results for the same inputs, so it is flaky until shown otherwise, and the scoreboard counts it (https://forge.invalid/runs/2)",
          );
        else expect(noted!.also).toBeUndefined();
      }),
  ),
  "an-artifact-report-is-the-asked-attempts": property(
    {
      asked: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4 })),
      made: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4 })),
      content: Schema.Literals(["report", "missing", "garbled"]),
    },
    ({ asked, made, content }) =>
      Effect.sync(() => {
        const commit = "a".repeat(40);
        const report: GateReport = {
          schema: "executor-gate/v1",
          commits: { head: commit, base: commit, tested: commit },
          tree: commit,
          run: {
            forge: "github",
            id: "45965330376",
            attempt: made,
            url: "https://forge.invalid/runs/45965330376",
            event: "pull_request",
            ref: "refs/pull/5521/merge",
          },
          platform: { os: "linux", arch: "x64", node: "24", bun: "1", cpus: 16 },
          startedAt: "2026-11-27T08:37:01.000Z",
          totalMs: 1,
          steps: [],
          proofCode: { touched: false, paths: [] },
          verdict: "pass",
        };
        const read = artifactReportOf({
          runId: "45965330376",
          attempt: asked,
          text:
            content === "missing"
              ? undefined
              : content === "garbled"
                ? "{"
                : Schema.encodeSync(GateReportJson)(report),
        });
        if (content !== "report") {
          expect(read.read).toBe("unusable");
          return;
        }
        if (made === asked) {
          expect(read.read).toBe("report");
          return;
        }
        expect(read).toEqual({
          read: "unusable",
          why: `run 45965330376's newest gate-report artifact is attempt ${made}'s, not attempt ${asked}'s: GitHub removes some of an earlier attempt's artifacts each time every job is re-run, so this attempt's report is gone or was never made`,
        });
      }),
  ),
  "a-re-run-is-timed-from-its-own-start": property(
    {
      attempt: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4 })),
      delaySeconds: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 6 * 3600 })),
      tookSeconds: Schema.Int.check(Schema.isBetween({ minimum: 60, maximum: 600 })),
      reported: Schema.Boolean,
    },
    ({ attempt, delaySeconds, tookSeconds, reported }) =>
      Effect.sync(() => {
        const iso = (ms: number) => new Date(ms).toISOString();
        const pushed = Date.parse("2026-11-27T05:28:44.000Z");
        const started = attempt === 1 ? pushed : pushed + delaySeconds * 1000;
        const verdictAt = started + tookSeconds * 1000;
        const timeline = {
          runCreatedAt: iso(pushed + 3000),
          headCommitAt: null,
          pushedAt: iso(pushed),
          clock: {
            attempt,
            startedAt: iso(started),
            from: attempt === 1 ? ("push" as const) : ("re-run" as const),
          },
          readAt: iso(verdictAt),
          jobs: [],
        };
        const run = {
          id: "45946043698",
          attempt,
          event: "pull_request",
          headSha: "a".repeat(40),
          status: "completed",
          conclusion: "success",
          createdAt: iso(pushed + 3000),
          startedAt: iso(started),
          url: "https://forge.invalid/runs/45946043698",
        };
        const gate = {
          status: "completed",
          conclusion: "success",
          startedAt: iso(started),
          completedAt: iso(verdictAt),
          runId: run.id,
          url: run.url,
        };
        const read = timelineOf(
          reported ? ({ timeline } as unknown as GateReport) : undefined,
          run,
          gate,
        )!;
        const fromCreation = attempt === 1 && !reported;
        expect(read.startsAt).toBe(fromCreation ? run.createdAt : iso(started));
        expect(read.startsFrom).toBe(
          fromCreation ? "run-created" : attempt === 1 ? "push" : "re-run",
        );
        expect(read.seconds).toBe(fromCreation ? tookSeconds - 3 : tookSeconds);
        expect(read.late).toBe(read.seconds > 300);
        const late = lateCause({ timeline, decidedAt: verdictAt, limitMs: 300_000 });
        expect(late === undefined).toBe(tookSeconds <= 300);
        if (late !== undefined)
          expect(late).toContain(
            attempt === 1 ? "after the push" : `after re-run attempt ${attempt} started`,
          );
        const scored = adapt([
          {
            schema: "executor-scoreboard-source/v1",
            kind: "gate-report",
            id: `run-${run.id}-${attempt}-gate-report`,
            origin: { file: "report", imported: "no" },
            ref: "refs/pull/7/merge",
            addedAt: iso(verdictAt),
            body: {
              schema: "executor-gate/v1",
              commits: { head: run.headSha, tested: run.headSha },
              tree: run.headSha,
              run: {
                id: run.id,
                attempt,
                url: run.url,
                event: "pull_request",
                ref: "refs/pull/7/merge",
              },
              platform: { os: "linux", arch: "x64", node: "24", bun: "1" },
              steps: [],
              timeline: { ...timeline, verdictPostedAt: iso(verdictAt) },
              verdict: "pass",
            },
          },
        ]);
        expect(scored.refused).toEqual([]);
        expect(scored.candidates.length).toBe(attempt === 1 ? 1 : 0);
        if (attempt === 1) expect(scored.candidates[0]!.seconds).toBe(tookSeconds);
      }),
  ),
  "only-the-asked-commit": property(
    {
      source: index(2),
      sourceHead: index(2),
      sourceRun: index(2),
      pullHead: index(3),
      gateState: index(3),
    },
    ({ source, sourceHead, sourceRun, pullHead, gateState }) =>
      Effect.sync(() => {
        const marker = "only-in-this-report";
        const report = reportOf(
          {
            ...emptyShape,
            blockingFailures: 1,
            marker,
            head: sourceHead === 0 ? asked : older,
            run: sourceRun === 0 ? runId : otherRunId,
          },
          "fail",
        );
        const head = [asked, older, newer][pullHead]!;
        const completedMs = startedMs + 100_000;
        const facts: VerdictFacts = {
          ...noFacts(asked, pullNumber),
          olderHeads: [older],
          pull: pullAt(head),
          runs: [runFacts(null)],
          gate:
            gateState === 0
              ? completedGate("failure", completedMs)
              : gateState === 1
                ? {
                    ...completedGate("failure", completedMs),
                    status: "in_progress",
                    conclusion: null,
                    completedAt: null,
                  }
                : undefined,
          proof:
            source === 0
              ? proofStatus("failure", "Failed: 1 of 1 failed", true)
              : proofStatus("failure", "Not stored: the store refused it", false),
          report:
            source === 0
              ? storedOf(report, "fail", {
                  head: sourceHead === 0 ? asked : older,
                  run: sourceRun === 0 ? runId : otherRunId,
                })
              : undefined,
          artifact: source === 1 ? { read: "report", report } : undefined,
        };
        const next = settle(facts, clockAt(completedMs + 300_000));
        if (gateState !== 0 && head === newer) {
          const verdict = decided(next);
          expect(verdict.outcome).toBe("superseded");
          expect(verdict.next).toContain(newer);
          expect(verdict.sha).toBe(asked);
          return;
        }
        if (gateState !== 0) {
          expect(next.step).toBe("wait");
          return;
        }
        const verdict = decided(next);
        expect(verdict.sha).toBe(asked);
        const ours = sourceHead === 0 && sourceRun === 0;
        expect(renderVerdict(verdict).includes(marker)).toBe(ours);
        expect(verdict.outcome).toBe(ours ? "fail" : "no-verdict");
        if (head === newer) expect(verdict.notes.join("\n")).toContain(newer);
      }),
  ),
  "outcome-from-the-gate-job": property(
    {
      conclusion: index(gateConclusions.length),
      proof: index(proofVariants.length),
      artifact: index(3),
      failingSteps: count(3),
      failedTests: count(2),
      pending: count(4),
      unreadable: Schema.Boolean,
      annotated: Schema.Boolean,
      runCancelled: Schema.Boolean,
    },
    ({
      conclusion,
      proof,
      artifact,
      failingSteps,
      failedTests,
      pending,
      unreadable,
      annotated,
      runCancelled,
    }) =>
      Effect.sync(() => {
        const gateConclusion = gateConclusions[conclusion]!;
        const variant = proofVariants[proof]!;
        const shape = {
          ...emptyShape,
          blockingFailures: failingSteps,
          testFailures: failedTests,
          pendingAdmissions: pending,
        };
        const stored =
          variant === "pass-stored" ||
          variant === "inconclusive-stored" ||
          variant === "fail-stored";
        const proofVerdict = variant.startsWith("inconclusive")
          ? "inconclusive"
          : variant.startsWith("fail")
            ? "fail"
            : "pass";
        const description =
          proofVerdict === "inconclusive"
            ? "Inconclusive: the change touches proof code; needs its owner's review"
            : proofVerdict === "fail"
              ? "Failed: 1 of 3 failed"
              : "Passed: 3 of 3 proven";
        const gateVerdict = gateConclusion === "success" ? "pass" : "fail";
        const completedMs = startedMs + 200_000;
        const facts: VerdictFacts = {
          ...noFacts(asked, pullNumber),
          pull: pullAt(asked),
          runs: [runFacts(null)],
          run: runFacts(
            runCancelled ? "cancelled" : gateConclusion === "success" ? "success" : "failure",
          ),
          gate: completedGate(gateConclusion, completedMs),
          proof:
            variant === "absent"
              ? undefined
              : variant === "pending"
                ? proofStatus("pending", "Proof is being built", false)
                : proofStatus(
                    proofVerdict === "pass" ? "success" : "failure",
                    stored ? description : `Not stored: ${description}`,
                    stored,
                  ),
          report: stored ? storedOf(reportOf(shape, gateVerdict), proofVerdict) : undefined,
          artifact:
            artifact === 0
              ? undefined
              : {
                  read: "report",
                  report: reportOf(artifact === 1 ? shape : { ...shape, head: older }, gateVerdict),
                },
          annotations: unreadable ? [noVerdictAnnotation] : annotated ? [stepAnnotation] : [],
        };
        const verdict = decided(settle(facts, clockAt(completedMs + 300_000)));
        const causes = failingSteps + failedTests;
        const readable = stored || artifact === 1;
        const expected: VerdictOutcome =
          gateConclusion === "cancelled" || (runCancelled && gateConclusion !== "success")
            ? "superseded"
            : gateConclusion === "timed_out"
              ? "no-verdict"
              : gateConclusion === "success"
                ? proofVerdict === "inconclusive" && variant !== "pending"
                  ? "inconclusive"
                  : "pass"
                : unreadable
                  ? "no-verdict"
                  : readable
                    ? causes > 0
                      ? "fail"
                      : pending > 0
                        ? "admission-pending"
                        : "no-verdict"
                    : annotated
                      ? "fail"
                      : "no-verdict";
        expect(verdict.outcome).toBe(expected);
        expect(verdict.exitCode).toBe(verdictExitCodes[expected]);
        if (expected === "fail" && readable) expect(verdict.causes.length).toBe(causes);
      }),
  ),
  "one-entry-per-cause": property(
    {
      blockingFailures: count(30),
      nonBlockingFailures: count(3),
      testFailures: count(4),
      headJourneyFailures: count(4),
      notRunJourneys: count(40),
      baseJourneyFailures: count(5),
      passingJourneys: count(300),
      failedAdmissions: count(3),
      pendingAdmissions: count(60),
    },
    (shape) =>
      Effect.sync(() => {
        const expectedCauses =
          shape.blockingFailures +
          shape.testFailures +
          shape.headJourneyFailures +
          (shape.notRunJourneys > 0 ? 1 : 0) +
          shape.failedAdmissions;
        const failing = expectedCauses > 0 || shape.pendingAdmissions > 0;
        const completedMs = startedMs + 200_000;
        const facts: VerdictFacts = {
          ...noFacts(asked, pullNumber),
          pull: pullAt(asked),
          runs: [runFacts(null)],
          run: runFacts(failing ? "failure" : "success"),
          gate: completedGate(failing ? "failure" : "success", completedMs),
          proof: proofStatus(failing ? "failure" : "success", "Failed: 0 of 1 failed", true),
          report: storedOf(reportOf(shape, failing ? "fail" : "pass"), failing ? "fail" : "pass"),
        };
        const verdict = decided(settle(facts, clockAt(completedMs + 300_000)));
        expect(verdict.causes.length).toBe(expectedCauses);
        const lines = renderVerdict(verdict).split("\n");
        expect(lines.filter((line) => line.startsWith("✗")).length).toBe(
          Math.min(expectedCauses, causesShown),
        );
        expect(lines.filter((line) => line.startsWith("… and")).length).toBe(
          expectedCauses > causesShown ? 1 : 0,
        );
        expect(lines.filter((line) => line.startsWith("… awaiting")).length).toBe(
          shape.pendingAdmissions > 0 ? 1 : 0,
        );
        for (const line of lines.filter((candidate) => candidate.includes("reproduce: ")))
          expect(line).not.toContain(",");
        if (!failing) {
          expect(verdict.outcome).toBe("pass");
          expect(lines.length).toBeLessThanOrEqual(5);
        }
      }),
  ),
  "no-fail-without-a-cause": property(
    {
      manifest: index(3),
      artifact: index(4),
      annotationCauses: count(2),
      noVerdict: Schema.Boolean,
      reportCauses: count(3),
      pending: count(3),
      pushed: Schema.Boolean,
    },
    ({ manifest, artifact, annotationCauses, noVerdict, reportCauses, pending, pushed }) =>
      Effect.sync(() => {
        const shape = {
          ...emptyShape,
          blockingFailures: reportCauses,
          pendingAdmissions: pending,
          ...(pushed ? { pushedAt: isoOf(startedMs - 200_000) } : {}),
        };
        const completedMs = startedMs + 100_000;
        const facts: VerdictFacts = {
          ...noFacts(asked, pullNumber),
          pull: pullAt(asked),
          runs: [runFacts(null)],
          run: runFacts("failure"),
          gate: completedGate("failure", completedMs),
          proof:
            manifest === 0
              ? proofStatus("failure", "Not stored: the store refused it", false)
              : proofStatus("failure", "Failed: 1 of 1 failed", true),
          report:
            manifest === 0
              ? undefined
              : storedOf(reportOf(shape, "fail"), "fail", {
                  head: manifest === 2 ? asked : older,
                }),
          artifact:
            artifact === 0
              ? undefined
              : artifact === 1
                ? { read: "unusable", why: "the run has no such artifact" }
                : {
                    read: "report",
                    report: reportOf(
                      { ...shape, run: artifact === 3 ? runId : otherRunId },
                      "fail",
                    ),
                  },
          annotations: [
            ...(noVerdict ? [noVerdictAnnotation] : []),
            ...Array.from({ length: annotationCauses }, () => stepAnnotation),
          ],
        };
        const verdict = decided(settle(facts, clockAt(completedMs + 300_000)));
        const readable = (manifest === 2 || artifact === 3) && !noVerdict;
        if (verdict.outcome === "fail") {
          expect(verdict.causes.length).toBeGreaterThan(0);
          expect(verdict.next).toContain("fix it");
        } else expect(verdict.next).not.toContain("fix it");
        if (!noVerdict && !readable && annotationCauses === 0) {
          expect(verdict.outcome).toBe("no-verdict");
          expect(verdict.exitCode).toBe(verdictExitCodes["no-verdict"]);
          expect(verdict.next).toContain("tell the owner");
        }
        if (readable && reportCauses === 0 && pending === 0)
          expect(verdict.outcome).toBe("no-verdict");
        if (readable) expect(verdict.timeline?.startsFrom).toBe(pushed ? "push" : "run-created");
      }),
  ),
  "stored-report-only-with-its-hash": property(
    {
      hashMatches: Schema.Boolean,
      sizeMatches: Schema.Boolean,
      decodes: Schema.Boolean,
      reportFor: index(3),
    },
    ({ hashMatches, sizeMatches, decodes, reportFor }) =>
      Effect.sync(() => {
        const marker = "only-in-the-stored-file";
        const report = reportOf(
          {
            ...emptyShape,
            blockingFailures: 1,
            marker,
            pushedAt: isoOf(startedMs - 200_000),
            ...(reportFor === 1 ? { head: older } : {}),
            ...(reportFor === 2 ? { run: otherRunId } : {}),
          },
          "fail",
        );
        const text = decodes ? JSON.stringify(report) : "{ not a report";
        const named = "c".repeat(64);
        const manifest = {
          ...manifestOf(report, "fail"),
          reports: {
            gate: { path: "gate-report.json", sha256: named, bytes: text.length },
            plan: { path: "gate-plan.json", sha256: zeros, bytes: 1 },
          },
        };
        const stored = storedGateReport({
          manifest,
          file: {
            text,
            bytes: sizeMatches ? text.length : text.length + 1,
            sha256: hashMatches ? named : "d".repeat(64),
          },
        });
        const read = hashMatches && sizeMatches && decodes && reportFor === 0;
        expect(stored.read === "manifest" && stored.report !== undefined).toBe(read);
        const completedMs = startedMs + 100_000;
        const facts: VerdictFacts = {
          ...noFacts(asked, pullNumber),
          pull: pullAt(asked),
          runs: [runFacts(null)],
          run: runFacts("failure"),
          gate: completedGate("failure", completedMs),
          proof: proofStatus("failure", "Failed: 1 of 1 failed", true),
          report: stored,
          artifact: { read: "unusable", why: "not given" },
          annotations: [],
        };
        const verdict = decided(settle(facts, clockAt(completedMs + 300_000)));
        expect(renderVerdict(verdict).includes(marker)).toBe(read);
        expect(verdict.outcome).toBe(read ? "fail" : "no-verdict");
        if (read) expect(verdict.timeline?.startsFrom).toBe("push");
      }),
  ),
  "answer-from-the-asked-run": property(
    { wanted: index(2), pullRun: index(5), pushRun: index(5) },
    ({ wanted, pullRun, pushRun }) =>
      Effect.sync(() => {
        const event = (["pull_request", "push"] as const)[wanted]!;
        const ids = { pull_request: "2001", push: "2002" } as const;
        const states: readonly [number, number] = [pullRun, pushRun];
        const runs = (["pull_request", "push"] as const).flatMap((candidate, position) =>
          (states[position] ?? 0) === 0
            ? []
            : [
                {
                  ...runFacts((states[position] ?? 0) >= 3 ? "success" : null),
                  id: ids[candidate],
                  event: candidate,
                  url: runUrl(ids[candidate]),
                },
              ],
        );
        const checks = (["pull_request", "push"] as const).flatMap((candidate, position) => {
          const state = states[position] ?? 0;
          if (state < 2) return [];
          const done = state >= 3;
          return [
            {
              status: done ? "completed" : "in_progress",
              conclusion: !done ? null : state === 3 ? "success" : "failure",
              startedAt: isoOf(startedMs - 700_000 + position * 1000),
              completedAt: done ? isoOf(startedMs - 600_000 + position * 1000) : null,
              runId: ids[candidate],
              url: `${runUrl(ids[candidate])}/job/${position + 1}`,
            },
          ];
        });
        const facts: VerdictFacts = {
          ...noFacts(asked, event === "push" ? undefined : pullNumber),
          wanted: event,
          pull: event === "push" ? undefined : pullAt(asked),
          runs,
          checks,
        };
        const next = settle(facts, clockAt(startedMs + 30_000));
        const state = states[wanted] ?? 0;
        if (state < 3) {
          expect(next.step).toBe("wait");
          return;
        }
        const verdict = decided(next);
        expect(verdict.outcome).toBe(state === 3 ? "pass" : "no-verdict");
        expect(verdict.event).toBe(event);
        expect(verdict.run).toContain(`/runs/${ids[event]}`);
        expect(renderVerdict(verdict)).toContain(
          event === "push" ? "(push run" : "(pull request run",
        );
      }),
  ),
  "proof-of-the-asked-run": property(
    {
      order: Schema.Array(index(4)).check(Schema.isBetweenLength(0, 4)),
    },
    ({ order }) =>
      Effect.sync(() => {
        const ours = { run: "2001", viewer: `${proofStoreOrigin}/b/${"o".repeat(43)}/` };
        const theirs = { run: "2002", viewer: `${proofStoreOrigin}/b/${"t".repeat(43)}/` };
        const statuses = [
          { state: "success", description: "Passed: 1 of 1 proven", targetUrl: ours.viewer },
          { state: "success", description: "Passed: 1 of 1 proven", targetUrl: theirs.viewer },
          { state: "pending", description: "Proof is being built", targetUrl: runUrl(ours.run) },
          { state: "pending", description: "Proof is being built", targetUrl: runUrl(theirs.run) },
        ];
        const proofs = [...new Set(order)].map((position) => ({
          ...statuses[position]!,
          createdAt: isoOf(startedMs),
        }));
        const completedMs = startedMs - 600_000;
        const gateOf = (run: string, position: number): GateCheck => ({
          ...completedGate("success", completedMs),
          runId: run,
          url: `${runUrl(run)}/job/${position}`,
        });
        let facts: VerdictFacts = {
          ...noFacts(asked, pullNumber),
          pull: pullAt(asked),
          runs: [
            { ...runFacts("success"), id: ours.run, url: runUrl(ours.run) },
            { ...runFacts("success"), id: theirs.run, event: "push", url: runUrl(theirs.run) },
          ],
          checks: [gateOf(ours.run, 1), gateOf(theirs.run, 2)],
          proofs,
        };
        const readViewers: Array<string> = [];
        const clock = clockAt(startedMs + 30_000);
        let next = decide(facts, clock, 540);
        for (let reads = 0; reads < 8 && next.step === "read"; reads += 1) {
          const chosen = ofAskedRun(facts);
          if (next.what === "report") {
            const viewer = chosen.proof?.targetUrl ?? "";
            readViewers.push(viewer);
            const run = viewer === ours.viewer ? ours.run : theirs.run;
            facts =
              run === ours.run
                ? {
                    ...facts,
                    report: storedOf(reportOf(emptyShape, "pass"), "pass", { run: ours.run }),
                  }
                : { ...facts, otherBundles: [...facts.otherBundles, viewer] };
          } else if (next.what === "run")
            facts = { ...facts, run: facts.runs.find((run) => run.id === ours.run) };
          else if (next.what === "annotations") facts = { ...facts, annotations: [] };
          else facts = { ...facts, artifact: { read: "unusable", why: "not given" } };
          next = decide(facts, clock, 540);
        }
        const verdict = decided(next);
        expect(verdict.outcome).toBe("pass");
        expect(verdict.proof === undefined || verdict.proof === ours.viewer).toBe(true);
        const newestOfOurs = [...new Set(order)].find(
          (position) => position === 0 || position === 2,
        );
        expect(verdict.proof === ours.viewer).toBe(newestOfOurs === 0);
        expect(readViewers.filter((viewer) => viewer === theirs.viewer).length).toBeLessThanOrEqual(
          1,
        );
        expect(ofAskedRun(facts).proof?.targetUrl ?? ours.viewer).not.toBe(theirs.viewer);
      }),
  ),
  "github-hiccups-do-not-end-a-wait": property(
    {
      failures: Schema.Array(index(8)).check(Schema.isBetweenLength(0, 12)),
      intervalSeconds: Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 30 })),
      boundSeconds: Schema.Int.check(Schema.isBetween({ minimum: 30, maximum: 600 })),
    },
    ({ failures, intervalSeconds, boundSeconds }) =>
      Effect.sync(() => {
        const answers: ReadonlyArray<GithubAnswer> = [
          {
            status: 504,
            rateLimited: false,
            detail: "We couldn't respond to your request in time.",
          },
          { status: undefined, rateLimited: false, detail: "Transport error" },
          { status: 502, rateLimited: false, detail: "" },
          { status: 429, rateLimited: false, detail: "" },
          { status: 403, rateLimited: true, detail: "API rate limit exceeded" },
          { status: 401, rateLimited: false, detail: "Bad credentials" },
          { status: 404, rateLimited: false, detail: "Not Found" },
          { status: 403, rateLimited: false, detail: "Resource not accessible by integration" },
        ];
        const transient = (position: number) => position <= 4;
        const intervalMs = intervalSeconds * 1000;
        const deadlineMs = boundSeconds * 1000;
        let outage: Outage | undefined;
        let nowMs = 0;
        let ended: "not-transient" | "bound-spent" | undefined;
        for (const position of failures) {
          const step = afterFailure({
            outage,
            answer: answers[position]!,
            what: "GET /repos/o/r/commits/x/check-runs",
            nowMs,
            nowIso: `t+${nowMs}`,
            deadlineMs,
            intervalMs,
          });
          if (!transient(position)) {
            expect(step.next).toBe("stop");
            if (step.next === "stop") expect(step.reason).toBe("not-transient");
            ended = "not-transient";
            break;
          }
          if (nowMs + intervalMs > deadlineMs) {
            expect(step.next).toBe("stop");
            if (step.next === "stop") {
              expect(step.reason).toBe("bound-spent");
              expect(step.message).toContain("since t+");
            }
            ended = "bound-spent";
            break;
          }
          expect(step.next).toBe("retry");
          if (step.next === "retry") {
            expect(step.first).toBe(outage === undefined);
            expect(step.outage.sinceMs).toBe(outage?.sinceMs ?? nowMs);
            outage = step.outage;
          }
          nowMs += intervalMs;
        }
        if (ended === undefined) expect(outage?.attempts ?? 0).toBe(failures.length);
      }),
  ),
  "github-outage-ends-with-the-bound": property(
    {
      intervalSeconds: Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 30 })),
      boundSeconds: Schema.Int.check(Schema.isBetween({ minimum: 30, maximum: 600 })),
    },
    ({ intervalSeconds, boundSeconds }) =>
      Effect.sync(() => {
        const intervalMs = intervalSeconds * 1000;
        const deadlineMs = boundSeconds * 1000;
        let outage: Outage | undefined;
        let nowMs = 0;
        let attempts = 0;
        for (;;) {
          attempts += 1;
          const step = afterFailure({
            outage,
            answer: { status: 504, rateLimited: false, detail: "" },
            what: "GET /rate_limit",
            nowMs,
            nowIso: `t+${nowMs}`,
            deadlineMs,
            intervalMs,
          });
          if (step.next === "stop") {
            expect(step.reason).toBe("bound-spent");
            expect(nowMs + intervalMs).toBeGreaterThan(deadlineMs);
            expect(step.message).toContain(`${attempts} attempt`);
            break;
          }
          expect(nowMs + intervalMs).toBeLessThanOrEqual(deadlineMs);
          outage = step.outage;
          nowMs += intervalMs;
          expect(attempts).toBeLessThanOrEqual(Math.floor(deadlineMs / intervalMs) + 1);
        }
      }),
  ),
  "wait-is-bounded": property(
    {
      elapsedSeconds: count(1200),
      maxSeconds: Schema.Int.check(Schema.isBetween({ minimum: 30, maximum: 600 })),
      gateState: index(3),
    },
    ({ elapsedSeconds, maxSeconds, gateState }) =>
      Effect.sync(() => {
        const facts: VerdictFacts = {
          ...noFacts(asked, pullNumber),
          pull: pullAt(asked),
          runs: [runFacts(null)],
          proof: proofStatus("pending", "Proof is being built", false),
          gate:
            gateState === 0
              ? undefined
              : {
                  ...completedGate("failure", startedMs),
                  status: gateState === 1 ? "queued" : "in_progress",
                  conclusion: null,
                  completedAt: null,
                },
        };
        const next = settle(
          facts,
          clockAt(startedMs + elapsedSeconds * 1000, maxSeconds),
          maxSeconds,
        );
        if (elapsedSeconds < maxSeconds) {
          expect(next.step).toBe("wait");
          return;
        }
        const verdict = decided(next);
        expect(verdict.outcome).toBe("gave-up");
        expect(verdict.exitCode).toBe(verdictExitCodes["gave-up"]);
        expect(verdict.next).toContain(`--sha ${asked}`);
        expect(verdict.next).toContain(`--pr ${pullNumber}`);
      }),
  ),
  "no-verdict-says-what-resolves-it": property(
    {
      kind: Schema.Literals(["unreadable", "not run"]),
      machines: Schema.Array(Schema.Literals(["unprepared"])).check(Schema.isBetweenLength(1, 3)),
    },
    ({ kind, machines }) =>
      Effect.sync(() => {
        const message =
          kind === "unreadable"
            ? "The run's results could not be read, so nothing was judged. Re-run this job."
            : noVerdictMessage({
                commit: asked,
                unprepared: machines.map((_, index) => ({
                  job: `journeys after ${index} self-host`,
                  id: index,
                  step: "Run ./.github/actions/bun",
                  command: "Journeys",
                  label: `the journeys of machine ${index} on the head`,
                })),
                errors: new Map(),
              });
        const completedMs = startedMs + 200_000;
        const facts: VerdictFacts = {
          ...noFacts(asked, pullNumber),
          pull: pullAt(asked),
          runs: [runFacts(null)],
          run: runFacts("failure"),
          gate: completedGate("failure", completedMs),
          proof: undefined,
          report: undefined,
          artifact: undefined,
          annotations: [
            {
              level: "failure",
              title: kind === "unreadable" ? noVerdictTitles.unreadable : noVerdictTitles.notRun,
              message,
            },
          ],
        };
        const verdict = decided(settle(facts, clockAt(completedMs + 300_000)));
        expect(verdict.outcome).toBe("no-verdict");
        expect(verdict.exitCode).toBe(verdictExitCodes["no-verdict"]);
        expect(verdict.next).toContain("neither a pass nor a fail and not a reason to change code");
        if (kind === "unreadable") {
          expect(verdict.headline).toContain("could not read its own results");
          expect(verdict.next).toContain("re-run the gate job");
          return;
        }
        expect(verdict.headline).not.toContain("could not read its own results");
        expect(verdict.next).not.toContain("re-run the gate job");
        expect(verdict.next).toContain(notRunNext);
        const summary = "could not be prepared";
        expect(verdict.headline).toContain(summary);
        expect(verdict.headline).toContain("nothing that ran failed");
        expect(noVerdictStatusOf(message).startsWith("No verdict: ")).toBe(true);
        expect(noVerdictStatusOf(message).length).toBeLessThanOrEqual(140);
        const comment = renderNoVerdictComment({
          marker: "<!-- m -->",
          head: asked,
          runUrl: runUrl(runId),
          message,
          previous: undefined,
        });
        expect(comment).toContain(summary);
        expect(comment).toContain(notRunNext);
        expect(comment).not.toContain("Proof pending");
      }),
  ),
});
