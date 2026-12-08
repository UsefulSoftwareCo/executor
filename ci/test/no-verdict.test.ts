import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, FileSystem, Option, Path, Schema } from "effect";
import type {
  AdmissionUnit,
  AdmissionUnitResult,
  GatePlan,
  GateReport,
  JourneySideRun,
  Timeline,
} from "../src/contracts/gate.ts";
import {
  admissionResults,
  mergeReports,
  recordBacklogUnits,
} from "../src/implementation/gate/commands.ts";
import {
  admissionFileSeparator,
  admissionUnitBudgetMs,
  journeyFileOf,
} from "../src/contracts/gate-paths.ts";
import { journeys as declaredJourneys } from "../../journeys/src/journeys/index.ts";
import {
  fileAdmissionPlan,
  fileHarnessPlan,
  harnessCheckLabel,
  fileRunsPerCell,
  finishedUnitKey,
  finishedUnitsOf,
  harnessCheckUnits,
  unitsOfFile,
  harnessMemberKey,
  journeyAdmission,
  journeyRecordKey,
  harnessAssignment,
  journeyCostKey,
  journeyHarnessCheck,
  readFinishedUnits,
  runCostKey,
  scheduleAdmission,
  type FinishedUnits,
} from "../src/implementation/gate/plan.ts";
import { AdmissionUnitResultJson } from "../src/contracts/gate.ts";
import { NodeServices } from "@effect/platform-node";
import { journeyStepResult } from "../src/implementation/gate/journeys.ts";
import { manifestGateOf } from "../src/implementation/gate/report.ts";
import { ownerReviewReasons, type ProofManifest } from "../src/contracts/proof-manifest.ts";
import { proofStatus } from "../src/implementation/proof-comment.ts";
import { verdictOf } from "../src/implementation/gate/report.ts";
import { noVerdictMessage, noVerdictOf } from "../src/implementation/gate/no-verdict.ts";
import {
  productFailureOf,
  withTestResults,
  withWorkerDeaths,
} from "../src/implementation/gate/machine-results.ts";
import { workerDeathWatch } from "../../lab/src/contracts/worker-death.ts";
import { admissionFailureLines, admissionRunFailures } from "../src/contracts/admission.ts";
import { causesOf } from "../src/contracts/verdict.ts";
import { failuresTail, summarizeTests } from "../src/implementation/gate/tests.ts";
import { gateSteps, hostedStepId } from "../src/implementation/gate/steps.ts";
import { artifactsToDownload } from "../src/implementation/gate/run-artifacts.ts";
import { admissionProgressOf, renderPlan } from "../src/implementation/gate/plan-render.ts";
import declarations from "./no-verdict.verifies.ts";

const slowMs = 3_600_000;

const membersOfUnit = (unit: AdmissionUnit) =>
  unit.journeys?.map((member) => member.journey) ?? unit.file.split(admissionFileSeparator);

const unitResultOf = (
  unit: AdmissionUnit,
  outcome: "passed" | "unfinishable",
  runs: number,
): AdmissionUnitResult => ({
  kind: unit.kind,
  file: unit.file,
  key: unit.key,
  cacheKey: unit.cacheKey,
  plannedRuns: unit.runs,
  cell: unit.cell,
  part: unit.part,
  outcome,
  runs,
  ...(outcome === "unfinishable" ? { runningMs: slowMs } : {}),
  failedRuns: 0,
  durationMs: 1_000,
  commit: "c".repeat(40),
  recordedAt: "2026-12-07T09:00:00.000Z",
  ...(unit.journeys === undefined
    ? {}
    : {
        journeys: unit.journeys.map((member) => ({
          journey: member.journey,
          key: member.key,
          runs,
          failedRuns: 0,
          longestMs: 1_000,
        })),
      }),
});

const slowHarnessCheck = (input: {
  readonly kind: "tests" | "hosted" | "journeys";
  readonly key: string;
  readonly count: number;
  readonly pick: number;
  readonly finished: FinishedUnits;
}) => {
  const files = Array.from({ length: input.count }, (_, index) =>
    input.kind === "hosted"
      ? `apps/hosted/x/test/s${index}.test.ts`
      : `packages/x/test/s${index}.test.ts`,
  );
  if (input.kind === "journeys") {
    const ids = declaredJourneys.map((journey) => journey.id);
    const slow = ids[input.pick % ids.length]!;
    const check = journeyHarnessCheck({
      key: input.key,
      finished: input.finished,
      costs: new Map(
        Array.from({ length: 12 }, (_, cell) => [journeyCostKey(slow, cell), slowMs] as const),
      ),
      timings: new Map(),
    });
    return { slow, ...check };
  }
  const kind = input.kind;
  const slow = files[input.pick % files.length]!;
  const measured = new Map(
    Array.from(
      { length: 12 },
      (_, cell) => [runCostKey(kind, slow, cell), admissionUnitBudgetMs[kind]] as const,
    ),
  );
  const units = harnessCheckUnits({
    kind,
    key: input.key,
    files: files.map((file) => ({ file, shape: { totalMs: 3_000, longestMs: 1_000 } })),
    measured,
    finished: input.finished,
  });
  return {
    slow,
    units,
    plan: fileHarnessPlan({
      kind,
      key: input.key,
      files,
      finished: input.finished,
      units,
    }),
  };
};

const Fate = Schema.Literals([
  "reported",
  "failed in setup",
  "failed in its command",
  "cancelled in setup",
  "no job",
]);
const kinds = [
  { prefix: "checks", name: "checks", command: "Gate steps" },
  { prefix: "tests", name: "tests", command: "Gate steps" },
  { prefix: "hosted", name: "hosted", command: "Hosted tests" },
  { prefix: "journeys after 3", name: "journeys after 3 self-host", command: "Journeys" },
  { prefix: "journeys before 12", name: "journeys before 12 local", command: "Journeys" },
] as const;

const at = "2026-11-26T19:42:46Z";
const jobOf = (kind: (typeof kinds)[number], fate: typeof Fate.Type, index: number) => {
  const setupFails = fate === "failed in setup" || fate === "cancelled in setup";
  return {
    id: 1000 + index,
    name: kind.name,
    runner: null,
    createdAt: at,
    startedAt: at,
    completedAt: at,
    conclusion:
      fate === "reported" ? "success" : fate === "cancelled in setup" ? "cancelled" : "failure",
    steps: [
      { name: "Run actions/checkout@v5", startedAt: at, completedAt: at, conclusion: "success" },
      {
        name: "Run ./.github/actions/suite-images",
        startedAt: at,
        completedAt: at,
        conclusion: setupFails ? "failure" : "success",
      },
      {
        name: kind.command,
        startedAt: setupFails ? null : at,
        completedAt: setupFails ? null : at,
        conclusion: setupFails
          ? "skipped"
          : fate === "failed in its command"
            ? "failure"
            : "success",
      },
    ],
  };
};

const judgeProductFailure = (
  side: "after" | "before",
  cause: "build" | "start",
  headJourneys: "passed" | "failed",
) => {
  const commit = "c".repeat(40);
  const runLog =
    "CloudStartFailed: Cloud did not become ready (plan-failed): alchemy dev reported a failure (alchemy dev: run failed; waiting for the next file change to retry.); its whole output, with the error it printed, is in the log. Log: /tmp/x/cloud-template.log\n";
  const startLog =
    "alchemy dev: run failed; waiting for the next file change to retry.\nError: Invalid external emulator configuration\n    at emulators.ts:20:32\n";
  const outcomes = [
    {
      journey: "a.web",
      file: "journeys/test/a.journey.ts",
      status: "not-run" as const,
      durationMs: 0,
      checkpoints: [],
    },
  ];
  const productFailed = productFailureOf({
    side,
    buildCode: cause === "build" ? 1 : 0,
    buildLog: "journeys:base: apps:build failed: exit 2\n",
    runCode: cause === "build" ? -1 : 1,
    runLog: cause === "build" ? "" : runLog,
    outcomes,
    run: { tests: [], modulesFailed: [] },
    startLog,
  })!;
  expect(productFailed).toContain(cause === "build" ? "did not build" : "did not start");
  if (cause === "start") expect(productFailed).toContain("Invalid external emulator configuration");
  const machine = (
    machineSide: "after" | "before",
    shard: number,
    status: "passed" | "failed",
    failed?: string,
  ): JourneySideRun => ({
    side: machineSide,
    shard,
    commit,
    files: ["journeys/test/a.journey.ts"],
    isolation: "loopback-only namespace",
    buildMs: 1000,
    runMs: 1000,
    overlays: [],
    replay: `JOURNEY_ONLY=a.web bun run journeys journeys/test/a.journey.ts`,
    network: {
      mode: "isolated",
      how: "this process's namespace has no outside route",
      attempts: [],
    },
    outcomes: failed === undefined ? [{ ...outcomes[0]!, status, durationMs: 1000 }] : outcomes,
    ...(failed === undefined ? {} : { productFailed: failed }),
  });
  const failing = machine(side, 1, "passed", productFailed);
  const other = machine("after", 0, headJourneys);
  const reportOf = (
    group: "checks" | "tests" | "journeys",
    runs: ReadonlyArray<JourneySideRun>,
  ): GateReport => ({
    schema: "executor-gate/v1",
    commits: { head: commit, base: commit, tested: commit },
    tree: commit,
    platform: { os: "linux", arch: "x64", node: "24", bun: "1.4.4", cpus: 16 },
    group,
    startedAt: "2026-11-27T00:00:00.000Z",
    totalMs: 1000,
    steps: runs.map((run) =>
      journeyStepResult({
        run,
        buildCode: run.productFailed !== undefined && cause === "build" ? 1 : 0,
        runCode: 0,
        startedAtMs: 0,
        buildTail: "",
        runTail: "",
        key: "k",
        newJourneys: new Set(["a.web"]),
      }),
    ),
    ...(runs.length === 0 ? {} : { journeys: runs }),
    proofCode: { touched: false, paths: [] },
    verdict: "pass",
  });
  const merged = mergeReports(
    [
      reportOf("checks", []),
      reportOf("tests", []),
      reportOf("journeys", [other]),
      reportOf("journeys", [failing]),
    ],
    undefined,
    [],
  );
  const step = merged.report.steps.find((candidate) => candidate.id === `journeys-${side}-1`)!;
  expect(step.outcome).toBe("failed");
  if (side === "after") {
    expect(merged.report.verdict).toBe("fail");
    expect(merged.failedElsewhere).toBe(true);
    expect(step.next).toContain("failure of the change");
    expect(step.next).toContain(cause === "build" ? "bun run journeys:build" : failing.replay);
    return;
  }
  expect(step.blocking).toBe(false);
  expect(step.next).not.toContain("New in this change");
  expect(merged.report.verdict).toBe(headJourneys === "passed" ? "pass" : "fail");
  const gate = manifestGateOf(merged.report);
  const reasons = ownerReviewReasons({ gate });
  expect(
    reasons.some(
      (reason) =>
        reason.includes("the base's product did not") && reason.includes("nothing was compared"),
    ),
  ).toBe(true);
  const reason = reasons.find((candidate) => candidate.includes("nothing was compared"))!;
  expect(reason.split("did not").length - 1).toBe(1);
  if (cause === "start")
    expect(reason).toContain(
      "CloudStartFailed, and its log says Error: Invalid external emulator configuration",
    );
  const status = proofStatus({
    verdictFrom: "gate",
    gate,
    counts: { planned: 1, passed: headJourneys === "passed" ? 1 : 0, failed: 0 },
    plan: undefined,
  } as unknown as ProofManifest).description;
  expect(status.length).toBeLessThanOrEqual(140);
  expect(status).toContain(
    "needs its owner's review: the base did not build or start on 1 machine",
  );
  expect(status.match(/(\d+) steps? failed/u)?.[1]).toBe(
    headJourneys === "failed" ? "1" : undefined,
  );
};

const judgeWorkerDeath = (input: {
  readonly side: "after" | "before";
  readonly ended: "replaced" | "stopped";
  readonly memory: boolean;
  readonly diedAtMs: number;
  readonly journeys: ReadonlyArray<{
    readonly startMs: number;
    readonly durationMs: number;
    readonly status: "passed" | "failed";
  }>;
}) => {
  const commit = "c".repeat(40);
  const origin = Date.parse("2026-11-27T00:00:00.000Z");
  const diedAt = origin + input.diedAtMs;
  const watch = workerDeathWatch();
  const oom = "Fatal process out of memory: Zone";
  const lines: ReadonlyArray<readonly [string, number]> = [
    ["[07:43:30.208] INFO (#34): Plan ready (4.4s)", origin],
    [
      input.ended === "replaced"
        ? '[07:43:31.100] WARN (#140): The Workers runtime for "Api" exited unexpectedly (exit code null, signal SIGABRT); starting a replacement on the same ports.'
        : '[07:43:31.100] ERROR (#140): The Workers runtime for "Api" stopped after 3 restarts within 60 seconds. Fix the crash and restart the dev session.',
      diedAt,
    ],
    ["workerd/server/server.c++:4321: info: inspector listening", diedAt],
    ["[Dashboard] GET /orgs 200", diedAt],
    ...(input.memory ? ([[oom, diedAt]] as const) : []),
    ["[07:43:31.400] INFO (#141): Api ready", diedAt + 300],
    ["  later unrelated line", diedAt + 400],
  ];
  for (const [line, atMs] of lines) watch.observe(line, atMs);
  const deaths = watch.deaths();
  expect(deaths.length).toBe(1);
  expect(deaths[0]!.worker).toBe("Api");
  expect(deaths[0]!.atMs).toBe(diedAt);
  expect(deaths[0]!.tail).not.toContain("[Dashboard] GET /orgs 200");
  expect(deaths[0]!.tail).not.toContain("later unrelated line");
  const ids = input.journeys.map((_, index) => `j${index}.web`);
  const outcomes = input.journeys.map((journey, index) => ({
    journey: ids[index]!,
    file: `journeys/test/j${index}.journey.ts`,
    status: journey.status,
    durationMs: journey.durationMs,
    checkpoints: journey.status === "failed" ? [] : ["cp1"],
    ...(journey.status === "failed" ? { failedAt: "cp1", detail: "the tree differed" } : {}),
  }));
  const times = input.journeys.map((journey, index) => ({
    journey: ids[index]!,
    startedAtMs: origin + journey.startMs,
    durationMs: journey.durationMs,
  }));
  const judged = withWorkerDeaths(outcomes, times, deaths);
  const running = ids.filter((_, index) => {
    const journey = input.journeys[index]!;
    return (
      journey.startMs <= input.diedAtMs && input.diedAtMs <= journey.startMs + journey.durationMs
    );
  });
  expect(judged.died.length).toBe(1);
  const death = judged.died[0]!;
  expect(death.running).toEqual(running);
  expect(death.at).toBe(new Date(diedAt).toISOString());
  if (input.ended === "stopped") expect(deaths[0]!.tail).toEqual([]);
  else if (input.memory) expect(death.reason).toContain(oom);
  expect(death.reason).toContain(input.ended === "replaced" ? "signal SIGABRT" : "not replaced");
  expect(death.cause).toBe(
    `Cloud's Api died during this run (${death.reason}) at ${death.at}; ${running.length === 0 ? "no journey was running" : `these journeys were running: ${running.join(", ")}`}`,
  );
  for (const [index, journey] of input.journeys.entries()) {
    const outcome = judged.outcomes[index]!;
    const inWindow = journey.startMs + journey.durationMs >= input.diedAtMs;
    if (journey.status === "passed") expect(outcome).toEqual(outcomes[index]);
    else if (!inWindow) expect(outcome).toEqual(outcomes[index]);
    else {
      expect(outcome.status).toBe("failed");
      expect(outcome.failedAt).toBeUndefined();
      expect(outcome.detail).toContain("failed while Cloud's Api was being replaced, or after it");
      expect(outcome.detail).toContain("the tree differed");
    }
  }
  const machine: JourneySideRun = {
    side: input.side,
    shard: 1,
    commit,
    files: ids.map((_, index) => `journeys/test/j${index}.journey.ts`),
    isolation: "loopback-only namespace",
    buildMs: 1000,
    runMs: 1000,
    overlays: [],
    replay: `JOURNEY_ONLY=${ids.join(",")} bun run journeys`,
    network: {
      mode: "isolated",
      how: "this process's namespace has no outside route",
      attempts: [],
    },
    outcomes: judged.outcomes,
    productDied: judged.died,
  };
  const { productDied: _, ...withoutDeaths } = machine;
  const headClean: JourneySideRun = {
    ...withoutDeaths,
    side: "after",
    shard: 0,
    outcomes: [
      {
        journey: "z.web",
        file: "journeys/test/z.journey.ts",
        status: "passed",
        durationMs: 1,
        checkpoints: [],
      },
    ],
  };
  const step = journeyStepResult({
    run: machine,
    buildCode: 0,
    runCode: input.journeys.some((journey) => journey.status === "failed") ? 1 : 0,
    startedAtMs: 0,
    buildTail: "",
    runTail: "",
    key: "k",
    newJourneys: new Set(),
  });
  expect(step.outcome).toBe("failed");
  expect(step.tail!.split("\n")[0]).toBe(death.cause);
  expect(step.next!.startsWith(death.cause)).toBe(true);
  expect(step.tail!.split("bun run journeys --update").length - 1).toBe(
    input.side === "before"
      ? 0
      : input.journeys.filter(
          (journey) =>
            journey.status === "failed" && journey.startMs + journey.durationMs < input.diedAtMs,
        ).length,
  );
  const report = (
    runs: ReadonlyArray<JourneySideRun>,
    group: "checks" | "tests" | "journeys",
  ): GateReport => ({
    schema: "executor-gate/v1",
    commits: { head: commit, base: commit, tested: commit },
    tree: commit,
    platform: { os: "linux", arch: "x64", node: "24", bun: "1.4.4", cpus: 16 },
    group,
    startedAt: "2026-11-27T00:00:00.000Z",
    totalMs: 1000,
    steps: runs.map((run) =>
      run === machine
        ? step
        : journeyStepResult({
            run,
            buildCode: 0,
            runCode: 0,
            startedAtMs: 0,
            buildTail: "",
            runTail: "",
            key: "k",
            newJourneys: new Set(),
          }),
    ),
    ...(runs.length === 0 ? {} : { journeys: runs }),
    proofCode: { touched: false, paths: [] },
    verdict: "pass",
  });
  const merged = mergeReports(
    [
      report([], "checks"),
      report([], "tests"),
      report([headClean], "journeys"),
      report([machine], "journeys"),
    ],
    undefined,
    [],
  );
  const failures = admissionRunFailures({
    exitCode: input.journeys.some((journey) => journey.status === "failed") ? 1 : 0,
    lines: [],
    died: judged.died.map((entry) => entry.cause),
  });
  expect(failures[0]).toBe(death.cause);
  if (input.side === "after") {
    expect(step.blocking).toBeUndefined();
    expect(step.next).toContain("failure of the change");
    expect(merged.report.verdict).toBe("fail");
    return;
  }
  expect(step.blocking).toBe(false);
  expect(merged.report.verdict).toBe("pass");
  const gate = manifestGateOf(merged.report);
  const reasons = ownerReviewReasons({ gate });
  expect(reasons.filter((reason) => reason.includes("a Cloud worker died")).length).toBe(1);
  expect(reasons.find((reason) => reason.includes("a Cloud worker died"))).toContain(
    death.cause.slice(0, 60),
  );
  const status = proofStatus({
    verdictFrom: "gate",
    gate,
    counts: { planned: 1, passed: 1, failed: 0 },
    plan: undefined,
  } as unknown as ProofManifest).description;
  expect(status.length).toBeLessThanOrEqual(140);
  expect(status).toContain("needs its owner's review: a Cloud worker that died on the base");
};

tests(declarations, {
  "unprepared-machine-gives-no-verdict": property(
    {
      fates: Schema.Array(Fate).check(Schema.isBetweenLength(1, 5)),
      failedElsewhere: Schema.Boolean,
    },
    ({ fates, failedElsewhere }) =>
      Effect.sync(() => {
        const machines = fates.map((fate, index) => ({
          kind: kinds[index % kinds.length]!,
          fate,
          index,
        }));
        const timeline: Timeline = {
          runCreatedAt: at,
          headCommitAt: null,
          readAt: at,
          jobs: machines
            .filter((machine) => machine.fate !== "no job")
            .map((machine) => jobOf(machine.kind, machine.fate, machine.index)),
        };
        const missing = machines
          .filter((machine) => machine.fate !== "reported")
          .map((machine) => ({
            label: `machine ${machine.index}`,
            jobPrefix: machine.kind.prefix,
          }));
        const result = noVerdictOf({ missing, timeline, failedElsewhere });
        const expected =
          missing.length > 0 &&
          !failedElsewhere &&
          machines.every(
            (machine) => machine.fate === "reported" || machine.fate === "failed in setup",
          );
        expect(result !== undefined).toBe(expected);
        if (result === undefined) return;
        expect(result.map((machine) => machine.job)).toEqual(
          machines
            .filter((machine) => machine.fate !== "reported")
            .map((machine) => machine.kind.name),
        );
        for (const machine of result)
          expect(machine.step).toBe("Run ./.github/actions/suite-images");
        const message = noVerdictMessage({
          commit: "87aa6de024".padEnd(40, "0"),
          unprepared: result,
          errors: new Map([[result[0]!.job, "Error: Unexpected HTTP response: 403"]]),
        });
        expect(message.startsWith("No verdict for 87aa6de024")).toBe(true);
        expect(message).toContain("Error: Unexpected HTTP response: 403");
        for (const machine of result) expect(message).toContain(`"${machine.job}"`);
        expect(message).not.toMatch(/reproduce|fix/u);
      }),
  ),
  "machine-report-carries-the-test-run": property(
    {
      journeys: Schema.Array(
        Schema.Struct({
          own: Schema.Literals(["passed", "failed", "not-run"]),
          test: Schema.Literals(["passed", "failed", "absent"]),
        }),
      ).check(Schema.isBetweenLength(1, 8)),
      buildFails: Schema.Boolean,
      named: Schema.Boolean,
      side: Schema.Literals(["after", "before"]),
    },
    ({ journeys, buildFails, named, side }) =>
      Effect.sync(() => {
        const outcomes = journeys.map((journey, index) => ({
          journey: `j${index}.web`,
          file: `journeys/test/j${index}.journey.ts`,
          status: journey.own,
          durationMs: journey.own === "not-run" ? 0 : 1000,
          checkpoints: [],
        }));
        const run = {
          tests: journeys.flatMap((journey, index) =>
            journey.test === "absent"
              ? []
              : [
                  {
                    name: `j${index}.web: a title`,
                    state: journey.test,
                    errors: journey.test === "failed" ? [`Egress denied: socket ${index}`] : [],
                  },
                ],
          ),
          modulesFailed: [{ file: "journeys/test/j0.journey.ts", errors: ["No test suite found"] }],
        };
        const judged = withTestResults(outcomes, run);
        judged.forEach((outcome, index) => {
          const journey = journeys[index]!;
          const failed =
            journey.own === "failed" || (journey.own === "passed" && journey.test === "failed");
          expect(outcome.status).toBe(
            journey.own === "not-run" ? "not-run" : failed ? "failed" : "passed",
          );
          if (journey.own === "passed" && journey.test === "failed")
            expect(outcome.detail).toContain(`Egress denied: socket ${index}`);
        });
        const runLog = named
          ? "\u001b[31mCloudStartFailed\u001b[39m: Cloud did not become ready (prepare): tar could not unpack x.tgz\n"
          : "";
        const failure = productFailureOf({
          side,
          buildCode: buildFails ? 1 : 0,
          buildLog: "journeys:base: apps:build failed: exit 2\n",
          runCode: buildFails ? -1 : 1,
          runLog,
          outcomes: buildFails
            ? outcomes.map((outcome) => ({ ...outcome, status: "not-run" as const }))
            : judged,
          run,
        });
        const nothingRan = judged.every((outcome) => outcome.status === "not-run");
        expect(failure !== undefined).toBe(buildFails || nothingRan);
        if (failure === undefined) return;
        expect(failure).toContain(side === "after" ? "the change's product" : "the base's product");
        if (buildFails) expect(failure).toContain("did not build");
        else {
          expect(failure).toContain("did not start");
          expect(failure).toContain(
            named ? "CloudStartFailed: Cloud did not become ready" : "No test suite found",
          );
        }
      }),
  ),
  "harness-finding-awaits-the-owner": property(
    {
      harness: Schema.Boolean,
      cell: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 11 })),
      runningSeconds: Schema.Int.check(Schema.isBetween({ minimum: 240, maximum: 400 })),
    },
    ({ harness, cell, runningSeconds }) =>
      Effect.sync(() => {
        const label = harness ? "harness:tests" : "apps/local/server/test/auth-api.test.ts";
        const slow = "apps/local/server/test/auth-api.test.ts";
        const plan = {
          admission: [
            {
              kind: "tests",
              file: label,
              key: "k",
              units: 3,
              done: 2,
              ...(harness ? { owed: [{ cell, passes: 1, member: slow }] } : {}),
              failed: [],
              unfinishable: [],
              state: "pending",
            },
          ],
          admissionUnits: { now: [], later: [], deferred: 0 },
          admissionBudget: { units: 48, set: true, variable: "GATE_ADMISSION_UNITS" },
        } as unknown as GatePlan;
        const [result] = admissionResults(plan, [
          {
            kind: "tests",
            file: slow,
            key: "k",
            cacheKey: `gate-adm-v2-tests-k-c${cell}-p0`,
            plannedRuns: 1,
            cell,
            part: 0,
            outcome: "unfinishable",
            runs: 0,
            runningMs: runningSeconds * 1000,
            failedRuns: 0,
            durationMs: runningSeconds * 1000,
            commit: "a".repeat(40),
            recordedAt: "2026-11-27T00:00:00.000Z",
          },
        ]);
        expect(result!.state).toBe(harness ? "awaits-owner" : "unfinishable");
        const verdict = verdictOf({ steps: [], admissions: [result!] });
        expect(verdict).toBe(harness ? "pass" : "fail");
        if (!harness) return;
        expect(result!.detail).toContain(slow);
        expect(result!.detail).toContain(`cell ${cell}`);
        expect(result!.detail).toContain(`${runningSeconds} s`);
        expect(result!.detail).toContain("does not fail the pull request");
      }),
  ),
  "a-slow-file-excuses-only-itself": property(
    {
      kind: Schema.Literals(["tests", "hosted", "journeys"]),
      count: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 80 })),
      pick: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 400 })),
      passed: Schema.Array(Schema.Boolean).check(Schema.isBetweenLength(1, 24)),
      everyOther: Schema.Boolean,
    },
    ({ kind, count, pick, passed, everyOther }) =>
      Effect.sync(() => {
        const check = slowHarnessCheck({
          kind,
          key: "c".repeat(64),
          count,
          pick,
          finished: new Map(),
        });
        const slowUnit = check.units.find((unit) => {
          const members = membersOfUnit(unit);
          return members.length === 1 && members[0] === check.slow;
        });
        expect(slowUnit).toBeDefined();
        const results = check.units.flatMap((unit, index) =>
          unit === slowUnit
            ? [unitResultOf(unit, "unfinishable", 0)]
            : membersOfUnit(unit).includes(check.slow) ||
                !(everyOther || passed[index % passed.length]!)
              ? []
              : [unitResultOf(unit, "passed", unit.runs)],
        );
        const got = new Map<string, number>();
        for (const result of results)
          if (result.outcome === "passed")
            for (const member of result.journeys?.map((run) => run.journey) ??
              result.file.split(admissionFileSeparator))
              got.set(
                `${member} ${result.cell}`,
                (got.get(`${member} ${result.cell}`) ?? 0) + result.runs,
              );
        const others = (check.plan.owed ?? []).filter((owed) => owed.member !== check.slow);
        expect(others.length).toBeGreaterThan(0);
        const othersHaveTheirPasses = others.every(
          (owed) => (got.get(`${owed.member} ${owed.cell}`) ?? 0) >= owed.passes,
        );
        const [verdict] = admissionResults(
          {
            admission: [check.plan],
            admissionUnits: { now: check.units, later: [], deferred: 0 },
            admissionBudget: { units: 384, set: false, variable: "GATE_ADMISSION_UNITS" },
          } as unknown as GatePlan,
          results,
        );
        expect(verdict!.state).toBe(othersHaveTheirPasses ? "awaits-owner" : "pending");
        expect(verdictOf({ steps: [], admissions: [verdict!] })).toBe(
          othersHaveTheirPasses ? "pass" : "fail",
        );
        expect(verdict!.detail).toContain(check.slow);
        expect(verdict!.detail).toContain("cannot finish one run alone");
      }),
  ),
  "a-slow-file-stops-no-other": property(
    {
      kind: Schema.Literals(["tests", "hosted", "journeys"]),
      count: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 80 })),
      pick: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 400 })),
    },
    ({ kind, count, pick }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const known = yield* fs.makeTempDirectoryScoped({ prefix: "slow-file-known-" });
          const reports = yield* fs.makeTempDirectoryScoped({ prefix: "slow-file-" });
          const key = "d".repeat(64);
          const first = slowHarnessCheck({ kind, key, count, pick, finished: new Map() });
          const slowUnit = first.units.find((unit) => {
            const members = membersOfUnit(unit);
            return members.length === 1 && members[0] === first.slow;
          })!;
          expect(slowUnit).toBeDefined();
          const directory = path.join(reports, "gate-backlog-0-attempt-1");
          yield* fs.makeDirectory(directory, { recursive: true });
          yield* fs.writeFileString(
            path.join(directory, "admission-unit.json"),
            Schema.encodeSync(AdmissionUnitResultJson)(unitResultOf(slowUnit, "unfinishable", 0)),
          );
          yield* recordBacklogUnits(reports, known);
          const finished = readFinishedUnits(known);
          const second = slowHarnessCheck({ kind, key, count, pick, finished });
          const owing = second.units.filter(
            (unit) => !membersOfUnit(unit).includes(first.slow),
          ).length;
          expect(owing).toBeGreaterThan(0);
          const scheduled = scheduleAdmission(
            [{ kind, file: harnessCheckLabel(kind), key, units: second.units }],
            finished,
          );
          const stillToRun = second.units.filter(
            (unit) => unit.cacheKey !== slowUnit.cacheKey,
          ).length;
          expect(
            scheduled.units.now.length + scheduled.units.later.length + scheduled.units.deferred,
          ).toBe(stillToRun);
          const [verdict] = admissionResults(
            {
              admission: [second.plan],
              admissionUnits: scheduled.units,
              admissionBudget: { units: 384, set: false, variable: "GATE_ADMISSION_UNITS" },
            } as unknown as GatePlan,
            [],
          );
          expect(verdict!.state).toBe("pending");
          expect(verdict!.detail).toContain(first.slow);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    { runs: 12 },
  ),
  "a-zero-budget-says-what-runs": property(
    {
      harnessFiles: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 80 })),
      ownFiles: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 6 })),
    },
    ({ harnessFiles, ownFiles }) =>
      Effect.sync(() => {
        const harnessKey = "e".repeat(64);
        const roster = Array.from(
          { length: harnessFiles },
          (_, index) => `packages/x/test/z${index}.test.ts`,
        );
        const harnessUnits = harnessCheckUnits({
          kind: "tests",
          key: harnessKey,
          files: roster.map((file) => ({ file, shape: { totalMs: 3_000, longestMs: 1_000 } })),
        });
        const own = Array.from({ length: ownFiles }, (_, index) => ({
          file: `packages/y/test/own${index}.test.ts`,
          key: `${index}`.repeat(64).slice(0, 64),
        }));
        const ownUnits = own.map((entry) =>
          unitsOfFile("tests", entry.file, entry.key, { totalMs: 3_000, longestMs: 1_000 }),
        );
        const scheduled = scheduleAdmission(
          [
            {
              kind: "tests",
              file: harnessCheckLabel("tests"),
              key: harnessKey,
              units: harnessUnits,
            },
            ...own.map((entry, index) => ({
              kind: "tests" as const,
              file: entry.file,
              key: entry.key,
              units: ownUnits[index]!,
            })),
          ],
          new Map(),
          0,
        );
        expect(scheduled.units.now).toEqual([]);
        expect(scheduled.units.later.length).toBeGreaterThan(0);
        for (const unit of scheduled.units.later) expect(unit.key).toBe(harnessKey);
        const plan = {
          commits: { tested: "a".repeat(40), head: "a".repeat(40), base: "b".repeat(40) },
          kind: "pull-request",
          changedFiles: [],
          proofCode: { touched: false, paths: [] },
          hosted: { planned: false, because: [] },
          journeys: {
            planned: [],
            considered: 0,
            shards: [],
            sharedReasons: [],
            overlays: [],
            notAffected: [],
            unattributedContract: [],
          },
          admission: [
            fileHarnessPlan({
              kind: "tests",
              key: harnessKey,
              files: roster,
              finished: new Map(),
              units: harnessUnits,
            }),
            ...own.map((entry) =>
              fileAdmissionPlan({
                kind: "tests",
                file: entry.file,
                key: entry.key,
                finished: new Map(),
                units: [],
              }),
            ),
          ],
          admissionUnits: scheduled.units,
          admissionBudget: { units: 0, set: true, variable: "GATE_ADMISSION_UNITS" },
        } as unknown as GatePlan;
        const text = renderPlan(plan);
        expect(text).not.toContain("switched off");
        expect(text).toContain(
          `GATE_ADMISSION_UNITS is 0, so no new or changed test file or journey is admitted on this push: ${ownFiles} are waiting`,
        );
        expect(text).toContain(
          `the ${scheduled.units.later.length} units in the backlog are theirs`,
        );
        const verdicts = admissionResults(plan, []);
        for (const verdict of verdicts) {
          expect(verdict.state).toBe("pending");
          expect(verdict.detail).not.toContain("switched off");
        }
        const [harness, ...rest] = verdicts;
        expect(harness!.detail).toContain(
          `${scheduled.units.later.length} run in this run's backlog`,
        );
        for (const verdict of rest)
          expect(verdict.detail).toContain(
            "no new or changed test file or journey is admitted on this push",
          );
      }),
  ),
  "a-cloud-worker-death-names-the-cause": property(
    {
      side: Schema.Literals(["after", "before"]),
      ended: Schema.Literals(["replaced", "stopped"]),
      memory: Schema.Boolean,
      diedAtMs: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 200_000 })),
      journeys: Schema.Array(
        Schema.Struct({
          startMs: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 150_000 })),
          durationMs: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 120_000 })),
          status: Schema.Literals(["passed", "failed"]),
        }),
      ).check(Schema.isBetweenLength(1, 4)),
    },
    (input) => Effect.sync(() => judgeWorkerDeath(input)),
  ),
  "hosted-failures-name-the-test": property(
    {
      tests: Schema.Array(
        Schema.Struct({
          file: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 })),
          state: Schema.Literals(["passed", "failed", "skipped"]),
          blankLines: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2 })),
          errors: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2 })),
        }),
      ).check(Schema.isBetweenLength(0, 26)),
      modules: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2 })),
      logged: Schema.Boolean,
    },
    ({ tests: ran, modules, logged }) =>
      Effect.sync(() => {
        const suite = gateSteps.find((step) => step.id === hostedStepId)!.reproduce;
        expect(suite).toBe("bun run test:hosted");
        const fileOf = (index: number) => `apps/hosted/cloud/test/f${index}.hosted.test.ts`;
        const errorsOf = (index: number, blank: number, count: number) =>
          Array.from(
            { length: count },
            (_, at) => `${"\n".repeat(blank)}Error: case ${index} broke ${at}\n    at f.ts:${at}`,
          );
        const run = {
          seed: 42,
          timeZone: "Pacific/Chatham",
          locale: "de_DE.UTF-8",
          breaches: [],
          unhandledErrors: [],
          tests: ran.map((test, index) => ({
            file: fileOf(test.file),
            name: `case ${index}`,
            state: test.state,
            durationMs: 10,
            errors: test.state === "failed" ? errorsOf(index, test.blankLines, test.errors) : [],
          })),
          modulesFailed: Array.from({ length: modules }, (_, index) => ({
            file: fileOf(index),
            errors: [`Error: module ${index} did not load`],
          })),
        };
        const summary = Option.getOrThrow(summarizeTests(JSON.stringify(run), suite));
        const failing = [
          ...run.tests
            .filter((test) => test.state !== "passed")
            .map((test) => ({
              file: test.file,
              name: test.name,
              first:
                test.errors.length === 0
                  ? "it failed with no error"
                  : `Error: ${test.name} broke 0`,
            })),
          ...run.modulesFailed.map((module, index) => ({
            file: module.file,
            name: "(the file failed to load or a hook failed)",
            first: `Error: module ${index} did not load`,
          })),
        ];
        const logTail = logged ? "last line of the hosted log" : undefined;
        const lines = failuresTail(summary, logTail).split("\n");
        const shown = failing.slice(0, 20);
        for (const [index, failure] of shown.entries()) {
          expect(lines[index * 3]).toBe(`✗ ${failure.file} › ${failure.name}`);
          expect(lines[index * 3 + 1]).toBe(`  ${failure.first}`);
          expect(lines[index * 3 + 2]).toBe(
            `  replay: LAB_SEED=42 LAB_TZ=Pacific/Chatham LAB_LANG=de_DE.UTF-8 bun run test:hosted ${failure.file}`,
          );
        }
        const rest = lines.slice(shown.length * 3);
        if (failing.length > 20)
          expect(rest[0]).toBe(
            `and ${failing.length - 20} more failures; replay all: LAB_SEED=42 LAB_TZ=Pacific/Chatham LAB_LANG=de_DE.UTF-8 bun run test:hosted`,
          );
        expect(lines.length).toBe(
          shown.length * 3 + (failing.length > 20 ? 1 : 0) + (logged ? 2 : 0) || 1,
        );
        if (logged) expect(lines.slice(-2)).toEqual(["", "last line of the hosted log"]);
      }),
  ),
  "a-re-run-reads-its-own-reports": property(
    {
      attempts: Schema.Array(
        Schema.Struct({
          number: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 12 })),
          units: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 48 })),
          backlog: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 12 })),
          machines: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 })),
        }),
      ).check(Schema.isBetweenLength(1, 6)),
      ids: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_000_000 }))),
    },
    ({ attempts: drawn, ids }) =>
      Effect.sync(() => {
        const numbers = new Set<number>();
        const attempts = [
          ...drawn,
          { number: 1, units: 3, backlog: 1, machines: 1 },
          { number: 11, units: 1, backlog: 1, machines: 2 },
        ].filter((entry) => {
          if (numbers.has(entry.number)) return false;
          numbers.add(entry.number);
          return true;
        });
        const uploads = attempts.flatMap((written, index) => {
          const attempt = written.number;
          const names = [
            "gate-plan",
            "gate-checks",
            "gate-tests",
            ...Array.from(
              { length: written.machines },
              (_, shard) => `gate-journeys-after-${shard}`,
            ),
            ...Array.from({ length: written.units }, (_, unit) => `gate-admission-${unit}`),
            ...Array.from(
              { length: written.machines },
              (_, shard) => `evidence-journeys-after-${shard}`,
            ),
            ...Array.from({ length: written.backlog }, (_, unit) => `backlog-${unit}`),
          ].map((name) => `${name}-attempt-${attempt}`);
          return [...names, "gate-report"].map((name, at) => ({
            id: ids[(index * 97 + at) % Math.max(1, ids.length)] ?? 5_000 - index * 97 - at,
            name,
            created_at: new Date(
              Date.parse("2026-11-27T07:25:00.000Z") + attempt * 400_000 + at * 10,
            ).toISOString(),
            expired: false,
            attempt,
          }));
        });
        for (const { number: attempt } of attempts) {
          const own = (prefix: string) =>
            uploads
              .filter((upload) => upload.attempt === attempt && upload.name.startsWith(prefix))
              .filter((upload) => upload.name !== "gate-report")
              .map((upload) => upload.name)
              .toSorted();
          const read = (pattern: string) =>
            artifactsToDownload(uploads, { patterns: [pattern], excluded: [] })
              .map((artifact) => artifact.name)
              .toSorted();
          expect(read(`gate-*-attempt-${attempt}`)).toEqual(own("gate-"));
          expect(read(`backlog-*-attempt-${attempt}`)).toEqual(own("backlog-"));
          expect(read(`evidence-journeys-*-attempt-${attempt}`)).toEqual(own("evidence-journeys-"));
          for (const name of read(`gate-*-attempt-${attempt}`)) {
            expect(name.startsWith("backlog-")).toBe(false);
            expect(name.endsWith(`-attempt-${attempt}`)).toBe(true);
          }
          expect(read(`gate-*-attempt-${attempt}`)).not.toContain("gate-report");
        }
      }),
  ),
  "head-product-failure-fails-the-change": property(
    {
      cause: Schema.Literals(["build", "start"]),
      headJourneys: Schema.Literals(["passed", "failed"]),
    },
    ({ cause, headJourneys }) =>
      Effect.sync(() => judgeProductFailure("after", cause, headJourneys)),
  ),
  "base-product-failure-awaits-the-owner": property(
    {
      cause: Schema.Literals(["build", "start"]),
      headJourneys: Schema.Literals(["passed", "failed"]),
    },
    ({ cause, headJourneys }) =>
      Effect.sync(() => judgeProductFailure("before", cause, headJourneys)),
  ),
  "harness-credit-survives-a-re-pack": property(
    {
      finishedEvery: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 5 })),
      slower: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 9 }))).check(
        Schema.isBetweenLength(1, 8),
      ),
      files: Schema.Int.check(Schema.isBetween({ minimum: 3, maximum: 30 })),
    },
    ({ finishedEvery, slower, files: fileCount }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const reports = yield* fs.makeTempDirectoryScoped({ prefix: "harness-reports-" });
          const known = yield* fs.makeTempDirectoryScoped({ prefix: "harness-known-" });
          const key = "c".repeat(64);
          const files = Array.from(
            { length: fileCount },
            (_, index) => `packages/x/test/f${index}.test.ts`,
          );
          const shaped = files.map((file, index) => ({
            file,
            shape: { totalMs: 2_000 + index * 700, longestMs: 1_000 + index * 300 },
          }));
          const journeyCosts = (ids: ReadonlyArray<string>, factor: number) =>
            new Map(
              ids.flatMap((id, index) =>
                [0, 1, 2, 3, 4, 5].map(
                  (cell) =>
                    [
                      journeyCostKey(id, cell),
                      (5_000 + (index % 7) * 3_000) * (index % slower.length === 0 ? factor : 1),
                    ] as const,
                ),
              ),
            );
          const fileCosts = (factor: number) =>
            new Map(
              files.flatMap((file, index) =>
                Array.from(
                  { length: 12 },
                  (_, cell) =>
                    [
                      runCostKey("tests", file, cell),
                      (4_000 + index * 900) * (index % slower.length === 0 ? factor : 1),
                    ] as const,
                ),
              ),
            );
          const first = journeyHarnessCheck({
            key,
            finished: new Map(),
            costs: new Map(),
            timings: new Map(),
          });
          const ids = [
            ...new Set(first.units.flatMap((unit) => (unit.journeys ?? []).map((m) => m.journey))),
          ];
          const firstFiles = harnessCheckUnits({
            kind: "tests",
            key,
            files: shaped,
            measured: fileCosts(1),
          });
          const finishedUnits = [...first.units, ...firstFiles].filter(
            (_, index) => index % finishedEvery === 0,
          );
          for (const [index, unit] of finishedUnits.entries()) {
            const directory = path.join(reports, `gate-backlog-${index}-attempt-1`);
            yield* fs.makeDirectory(directory, { recursive: true });
            yield* fs.writeFileString(
              path.join(directory, "admission-unit.json"),
              Schema.encodeSync(AdmissionUnitResultJson)({
                kind: unit.kind,
                file: unit.file,
                key: unit.key,
                cacheKey: unit.cacheKey,
                plannedRuns: unit.runs,
                cell: unit.cell,
                part: unit.part,
                outcome: "passed",
                runs: unit.runs,
                failedRuns: 0,
                durationMs: 60_000,
                commit: "c".repeat(40),
                recordedAt: "2026-11-27T06:00:00.000Z",
                ...(unit.journeys === undefined
                  ? {}
                  : {
                      journeys: unit.journeys.map((member) => ({
                        journey: member.journey,
                        key: member.key,
                        runs: unit.runs,
                        failedRuns: 0,
                        longestMs: 1_000,
                      })),
                    }),
              }),
            );
          }
          expect(yield* recordBacklogUnits(reports, known)).toBe(finishedUnits.length);
          const finished = readFinishedUnits(known);
          const factor = Math.max(...slower) + 1;
          const second = journeyHarnessCheck({
            key,
            finished,
            costs: journeyCosts(ids, factor),
            timings: new Map(),
          });
          const secondFiles = harnessCheckUnits({
            kind: "tests",
            key,
            files: shaped,
            measured: fileCosts(factor),
            finished,
          });
          const journeyCells = (units: ReadonlyArray<AdmissionUnit>) =>
            units.flatMap((unit) =>
              (unit.journeys ?? []).map((member) => `${member.journey} c${unit.cell}`),
            );
          const fileCells = (units: ReadonlyArray<AdmissionUnit>) =>
            units
              .filter((unit) => unit.journeys === undefined)
              .flatMap((unit) => unit.file.split(",").map((file) => `${file} c${unit.cell}`));
          const earnedJourneys = new Set(journeyCells(finishedUnits));
          const journeysGiven = harnessAssignment("journeys", ids);
          const filesGiven = harnessAssignment("tests", files);
          const needed = (fileCell: string) => {
            const [file, cell] = fileCell.split(" c");
            return filesGiven.runsIn(file!, Number(cell));
          };
          const runsByFileCell = new Map<string, number>();
          for (const unit of finishedUnits.filter((entry) => entry.journeys === undefined))
            for (const file of unit.file.split(","))
              runsByFileCell.set(
                `${file} c${unit.cell}`,
                (runsByFileCell.get(`${file} c${unit.cell}`) ?? 0) + unit.runs,
              );
          const earnedFiles = new Set(
            [...runsByFileCell].flatMap(([cell, runs]) => (runs >= needed(cell) ? [cell] : [])),
          );

          const askedJourneys = journeyCells(second.units);
          const askedFiles = fileCells(secondFiles);
          for (const cell of askedJourneys) expect(earnedJourneys.has(cell)).toBe(false);
          for (const cell of askedFiles) expect(earnedFiles.has(cell)).toBe(false);
          expect(new Set(askedJourneys).size).toBe(askedJourneys.length);
          const givenJourneyCells = ids.flatMap((id) =>
            [0, 1, 2, 3, 4, 5].flatMap((cell) =>
              journeysGiven.runsIn(id, cell) > 0 ? [`${id} c${cell}`] : [],
            ),
          );
          for (const cell of [...askedJourneys, ...earnedJourneys])
            expect(givenJourneyCells).toContain(cell);
          expect(askedJourneys.length + earnedJourneys.size).toBe(givenJourneyCells.length);
          expect(ids.length).toBeGreaterThan(300);
          const askedRuns = new Map<string, number>();
          for (const unit of secondFiles)
            for (const file of unit.file.split(","))
              askedRuns.set(
                `${file} c${unit.cell}`,
                (askedRuns.get(`${file} c${unit.cell}`) ?? 0) + unit.runs,
              );
          for (const file of files)
            for (let cell = 0; cell < 12; cell += 1) {
              const owed = Math.max(
                0,
                needed(`${file} c${cell}`) - (runsByFileCell.get(`${file} c${cell}`) ?? 0),
              );
              expect(askedRuns.get(`${file} c${cell}`) ?? 0).toBe(owed);
            }
          expect(second.plan.done).toBe(earnedJourneys.size);
          const filePlan = fileHarnessPlan({
            kind: "tests",
            key,
            files,
            finished,
            units: secondFiles,
          });
          expect(filePlan.done).toBe(earnedFiles.size);
          expect(filePlan.units).toBe(
            files.flatMap((file) =>
              Array.from({ length: 12 }, (_, cell) => filesGiven.runsIn(file, cell)).filter(
                (runs) => runs > 0,
              ),
            ).length,
          );
          const firstKeys = new Set(firstFiles.map((unit) => unit.cacheKey));
          for (const unit of secondFiles)
            if (firstKeys.has(unit.cacheKey))
              expect(firstFiles.find((old) => old.cacheKey === unit.cacheKey)!.file).toBe(
                unit.file,
              );
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    { runs: 12 },
  ),
  "a-recorded-pass-counts-once": property(
    {
      count: Schema.Int.check(Schema.isBetween({ minimum: 4, maximum: 12 })),
      removed: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 11 }))).check(
        Schema.isBetweenLength(1, 3),
      ),
      ran: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 9 }))).check(
        Schema.isBetweenLength(1, 12),
      ),
      journeys: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8 })),
      owed: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 12 })),
      lift: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 11 }))).check(
        Schema.isBetweenLength(1, 6),
      ),
    },
    ({ count, removed, ran, journeys: journeyCount, owed, lift }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const known = yield* fs.makeTempDirectoryScoped({ prefix: "pass-once-known-" });
          let round = 0;
          const record = (results: ReadonlyArray<AdmissionUnitResult>) =>
            Effect.gen(function* () {
              round += 1;
              const reports = yield* fs.makeTempDirectoryScoped({ prefix: "pass-once-" });
              for (const [index, result] of results.entries()) {
                const directory = path.join(reports, `gate-backlog-${index}-attempt-${round}`);
                yield* fs.makeDirectory(directory, { recursive: true });
                yield* fs.writeFileString(
                  path.join(directory, "admission-unit.json"),
                  Schema.encodeSync(AdmissionUnitResultJson)(result),
                );
              }
              yield* recordBacklogUnits(reports, known);
              return readFinishedUnits(known);
            });
          const passedOf = (unit: AdmissionUnit, runs: number): AdmissionUnitResult => ({
            kind: unit.kind,
            file: unit.file,
            key: unit.key,
            cacheKey: unit.cacheKey,
            plannedRuns: unit.runs,
            cell: unit.cell,
            part: unit.part,
            outcome: "passed",
            runs,
            failedRuns: 0,
            durationMs: 60_000,
            commit: "c".repeat(40),
            recordedAt: "2026-12-07T06:00:00.000Z",
            ...(unit.journeys === undefined
              ? {}
              : {
                  journeys: unit.journeys.map((member) => ({
                    journey: member.journey,
                    key: member.key,
                    runs,
                    failedRuns: 0,
                    longestMs: 1_000,
                  })),
                }),
          });

          const key = "a".repeat(64);
          const kind = "tests" as const;
          const roster = Array.from(
            { length: count },
            (_, index) => `packages/x/test/r${index}.test.ts`,
          );
          const shrunk = roster.filter((_, index) => !removed.includes(index));
          const costs = new Map(
            roster.flatMap((file) =>
              Array.from(
                { length: 12 },
                (_, cell) => [runCostKey(kind, file, cell), admissionUnitBudgetMs[kind]] as const,
              ),
            ),
          );
          const shaped = (files: ReadonlyArray<string>) =>
            files.map((file) => ({ file, shape: { totalMs: 5_000, longestMs: 2_000 } }));
          const before = harnessAssignment(kind, roster);
          const after = harnessAssignment(kind, shrunk);
          const first = harnessCheckUnits({ kind, key, files: shaped(roster), measured: costs });
          for (const unit of first) expect(unit.file).not.toContain(admissionFileSeparator);
          const partial = first.flatMap((unit, index) => {
            const raised = after.runsIn(unit.file, unit.cell) - before.runsIn(unit.file, unit.cell);
            const runs =
              unit.cacheKey.endsWith("-p0") && raised > 0 && raised < unit.runs
                ? raised
                : Math.min(unit.runs, ran[index % ran.length]!);
            return runs === 0 ? [] : [{ unit, runs }];
          });
          let finished = yield* record(partial.map(({ unit, runs }) => passedOf(unit, runs)));
          const credited = (file: string, cell: number) =>
            partial
              .filter(({ unit }) => unit.file === file && unit.cell === cell)
              .reduce((sum, { runs }) => sum + runs, 0);
          const second = harnessCheckUnits({
            kind,
            key,
            files: shaped(shrunk),
            measured: costs,
            finished,
          });
          const scheduledFiles = Array.from({ length: 12 }, (_, cell) => {
            const scheduled = scheduleAdmission(
              [
                {
                  kind,
                  file: harnessCheckLabel(kind),
                  key,
                  units: second.filter((unit) => unit.cell === cell),
                },
              ],
              finished,
            );
            expect(scheduled.units.deferred).toBe(0);
            return [...scheduled.units.now, ...scheduled.units.later];
          }).flat();
          for (const file of shrunk)
            for (let cell = 0; cell < 12; cell += 1)
              expect(
                scheduledFiles
                  .filter((unit) => unit.file === file && unit.cell === cell)
                  .reduce((sum, unit) => sum + unit.runs, 0),
              ).toBe(Math.max(0, after.runsIn(file, cell) - credited(file, cell)));
          finished = yield* record(scheduledFiles.map((unit) => passedOf(unit, unit.runs)));
          const settled = fileHarnessPlan({
            kind,
            key,
            files: shrunk,
            finished,
            units: harnessCheckUnits({
              kind,
              key,
              files: shaped(shrunk),
              measured: costs,
              finished,
            }),
          });
          expect(settled.state).toBe("reused");
          expect(settled.passes).toEqual({ earned: after.total, required: after.total });

          const subjects = declaredJourneys
            .filter((journey) => journey.instance !== "cloud" && journey.instance !== "self-host")
            .slice(0, journeyCount)
            .map((journey) => ({
              journey: journey.id,
              file: journeyFileOf(journey.id),
              key: harnessMemberKey(key, journey.id),
            }));
          const liftIn = (cell: number) => (lift[cell % lift.length]! % (owed - 1)) + 1;
          const firstJourneys = journeyAdmission({
            subjects,
            finished: new Map(),
            costs: new Map(),
            timings: new Map(),
            requiredIn: () => owed,
          }).groups.flatMap((group) => group.units);
          const ranJourneys = firstJourneys.filter(
            (unit) => unit.part === 0 && liftIn(unit.cell) < unit.runs,
          );
          finished = yield* record(ranJourneys.map((unit) => passedOf(unit, liftIn(unit.cell))));
          const raisedIn = (subject: (typeof subjects)[number], cell: number) =>
            owed +
            (ranJourneys.some(
              (unit) =>
                unit.cell === cell && unit.journeys!.some((member) => member.key === subject.key),
            )
              ? liftIn(cell)
              : 0);
          const secondJourneys = journeyAdmission({
            subjects,
            finished,
            costs: new Map(),
            timings: new Map(),
            requiredIn: raisedIn,
          }).groups.flatMap((group) => group.units);
          for (const subject of subjects)
            for (let cell = 0; cell < 6; cell += 1)
              expect(
                secondJourneys
                  .filter(
                    (unit) =>
                      unit.cell === cell &&
                      unit.journeys!.some((member) => member.key === subject.key),
                  )
                  .reduce((sum, unit) => sum + unit.runs, 0),
              ).toBe(owed);
          finished = yield* record(secondJourneys.map((unit) => passedOf(unit, unit.runs)));
          const admitted = journeyAdmission({
            subjects,
            finished,
            costs: new Map(),
            timings: new Map(),
            requiredIn: raisedIn,
          });
          for (const plan of admitted.plans) {
            expect(plan.state).toBe("reused");
            expect(plan.passes!.earned).toBe(plan.passes!.required);
          }
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    { runs: 12 },
  ),
  "admitted-when-every-member-has-its-runs": property(
    {
      files: Schema.Int.check(Schema.isBetween({ minimum: 3, maximum: 30 })),
      short: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 }))).check(
        Schema.isBetweenLength(1, 16),
      ),
      kind: Schema.Literals(["tests", "journeys"]),
    },
    ({ files: fileCount, short, kind }) =>
      Effect.sync(() => {
        const key = "b".repeat(64);
        const files = Array.from(
          { length: fileCount },
          (_, index) => `packages/x/test/v${index}.test.ts`,
        );
        const check =
          kind === "journeys"
            ? journeyHarnessCheck({
                key,
                finished: new Map(),
                costs: new Map(),
                timings: new Map(),
              })
            : (() => {
                const units = harnessCheckUnits({
                  kind,
                  key,
                  files: files.map((file) => ({
                    file,
                    shape: { totalMs: 3_000, longestMs: 1_000 },
                  })),
                });
                return {
                  units,
                  plan: fileHarnessPlan({ kind, key, files, finished: new Map(), units }),
                };
              })();
        const shortOf = (index: number) => short[index % short.length]!;
        const results = check.units.flatMap((unit, index) => {
          const runs = Math.max(0, unit.runs - shortOf(index));
          if (runs === 0) return [];
          return [
            {
              kind: unit.kind,
              file: unit.file,
              key: unit.key,
              cacheKey: unit.cacheKey,
              plannedRuns: runs,
              cell: unit.cell,
              part: unit.part,
              outcome: "passed" as const,
              runs,
              failedRuns: 0,
              durationMs: 1_000,
              commit: "c".repeat(40),
              recordedAt: "2026-12-07T08:00:00.000Z",
              ...(unit.journeys === undefined
                ? {}
                : {
                    journeys: unit.journeys.map((member) => ({
                      journey: member.journey,
                      key: member.key,
                      runs,
                      failedRuns: 0,
                      longestMs: 1_000,
                    })),
                  }),
            },
          ];
        });
        const got = new Map<string, number>();
        for (const result of results)
          for (const member of result.journeys?.map((run) => run.journey) ??
            result.file.split(admissionFileSeparator))
            got.set(
              `${member} ${result.cell}`,
              (got.get(`${member} ${result.cell}`) ?? 0) + result.runs,
            );
        const owed = check.plan.owed ?? [];
        expect(owed.length).toBe(check.plan.units);
        const met = owed.filter(
          (entry) => (got.get(`${entry.member} ${entry.cell}`) ?? 0) >= entry.passes,
        );
        const [verdict] = admissionResults(
          {
            admission: [check.plan],
            admissionUnits: { now: check.units, later: [], deferred: 0 },
            admissionBudget: { units: 384, set: false, variable: "GATE_ADMISSION_UNITS" },
          } as unknown as GatePlan,
          results,
        );
        expect(verdict!.done).toBe(met.length);
        expect(verdict!.state).toBe(met.length === owed.length ? "admitted" : "pending");
        expect(verdict!.passes).toEqual({
          earned: owed.reduce(
            (sum, entry) =>
              sum + Math.min(entry.passes, got.get(`${entry.member} ${entry.cell}`) ?? 0),
            0,
          ),
          required: check.plan.passes!.required,
        });
      }),
  ),
  "progress-counts-passes-earned": property(
    {
      runsPerCell: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60 })),
      recorded: Schema.Array(
        Schema.Struct({
          journey: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 30 })),
          cell: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5 })),
          runs: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 80 })),
          unit: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 })),
        }),
      ).check(Schema.isBetweenLength(0, 40)),
    },
    ({ runsPerCell, recorded }) =>
      Effect.sync(() => {
        const listed = journeyHarnessCheck({
          key: "d".repeat(64),
          finished: new Map(),
          costs: new Map(),
          timings: new Map(),
        });
        const ids = [
          ...new Set(listed.units.flatMap((unit) => (unit.journeys ?? []).map((m) => m.journey))),
        ].slice(0, 31);
        const subjects = ids.map((journey) => ({
          journey,
          file: listed.units
            .find((unit) => unit.journeys?.some((m) => m.journey === journey))!
            .file.split(",")[0]!,
          key: harnessMemberKey("e".repeat(64), journey),
        }));
        const finished = new Map(
          recorded
            .filter((entry) => entry.journey < subjects.length)
            .map((entry) => [
              journeyRecordKey({
                journeyKey: subjects[entry.journey]!.key,
                cell: entry.cell,
                unitKey: `u${entry.unit}`.padEnd(12, "0"),
                part: 0,
                members: 1,
              }),
              { outcome: "passed" as const, runs: entry.runs },
            ]),
        );
        const plan = journeyAdmission({
          subjects,
          finished,
          costs: new Map(),
          timings: new Map(),
          runsPerCell,
        });
        let total = 0;
        for (const subject of subjects) {
          const entry = plan.plans.find((candidate) => candidate.journey === subject.journey)!;
          const byCell = new Map<number, number>();
          for (const [cacheKey, record] of finished)
            if (cacheKey.includes(subject.key.slice(0, 40))) {
              const cell = Number(/-c(\d+)-/u.exec(cacheKey)![1]);
              byCell.set(cell, (byCell.get(cell) ?? 0) + record.runs);
            }
          const earned = [...byCell.values()].reduce(
            (sum, runs) => sum + Math.min(runsPerCell, runs),
            0,
          );
          expect(entry.passes).toEqual({ earned, required: runsPerCell * 6 });
          total += earned;
        }
        expect(admissionProgressOf(plan.plans)).toBe(
          `journeys: ${total.toLocaleString("en-US")} of ${(runsPerCell * 6 * subjects.length).toLocaleString("en-US")} passes earned`,
        );
      }),
  ),
  "a-file-stays-admitted-when-re-sliced": property(
    {
      kind: Schema.Literals(["tests", "hosted"]),
      firstMs: Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 240_000 })),
      secondMs: Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 240_000 })),
      earlier: Schema.Array(
        Schema.Struct({
          cell: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 11 })),
          runs: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 30 })),
        }),
      ).check(Schema.isBetweenLength(0, 6)),
      returned: Schema.Array(Schema.Boolean).check(Schema.isBetweenLength(0, 40)),
    },
    ({ kind, firstMs, secondMs, earlier, returned }) =>
      Effect.sync(() => {
        const file =
          kind === "tests" ? "packages/x/test/a.test.ts" : "apps/hosted/x/test/a.test.ts";
        const key = "f".repeat(64);
        const shape = { totalMs: 5_000, longestMs: 2_000 };
        const costs = (ms: number) =>
          new Map(
            Array.from({ length: 12 }, (_, cell) => [runCostKey(kind, file, cell), ms] as const),
          );
        const perCell = fileRunsPerCell(kind);
        const earlierRecords = earlier.map(
          (entry, index) =>
            [
              `gate-adm-v2-${kind}-${key.slice(0, 40)}-c${entry.cell}-p${index}-old`,
              entry,
            ] as const,
        );
        const before = finishedUnitsOf(
          earlierRecords.map(([cacheKey, entry]) =>
            finishedUnitKey(cacheKey, { outcome: "passed", runs: entry.runs }),
          ),
        );
        const first = unitsOfFile(kind, file, key, shape, costs(firstMs), new Map(), before);
        const firstPlan = fileAdmissionPlan({ kind, file, key, finished: before, units: first });
        const ran = first.filter(
          (_, index) => returned[index % Math.max(1, returned.length)] ?? true,
        );
        const results = ran.map((unit) => ({
          kind,
          file,
          key,
          cacheKey: unit.cacheKey,
          plannedRuns: unit.runs,
          cell: unit.cell,
          part: unit.part,
          outcome: "passed" as const,
          runs: unit.runs,
          failedRuns: 0,
          durationMs: 1_000,
          commit: "c".repeat(40),
          recordedAt: "2026-11-27T08:00:00.000Z",
        }));
        const [verdict] = admissionResults(
          {
            admission: [firstPlan],
            admissionUnits: { now: first, later: [], deferred: 0 },
            admissionBudget: { units: 384, set: false, variable: "GATE_ADMISSION_UNITS" },
          } as unknown as GatePlan,
          results,
        );
        const after = finishedUnitsOf([
          ...earlierRecords.map(([cacheKey, entry]) =>
            finishedUnitKey(cacheKey, { outcome: "passed", runs: entry.runs }),
          ),
          ...results.map((result) => finishedUnitKey(result.cacheKey, result)),
        ]);
        const second = unitsOfFile(kind, file, key, shape, costs(secondMs), new Map(), after);
        const secondPlan = fileAdmissionPlan({ kind, file, key, finished: after, units: second });
        const earned = (cell: number) =>
          earlier
            .filter((entry) => entry.cell === cell)
            .reduce((sum, entry) => sum + entry.runs, 0) +
          results
            .filter((result) => result.cell === cell)
            .reduce((sum, result) => sum + result.runs, 0);
        for (let cell = 0; cell < 12; cell += 1) {
          const asked = second
            .filter((unit) => unit.cell === cell)
            .reduce((sum, unit) => sum + unit.runs, 0);
          expect(asked).toBe(Math.max(0, perCell - earned(cell)));
        }
        expect(secondPlan.passes).toEqual({
          earned: Array.from({ length: 12 }, (_, cell) => Math.min(perCell, earned(cell))).reduce(
            (sum, value) => sum + value,
            0,
          ),
          required: perCell * 12,
        });
        expect(verdict!.state === "admitted" || verdict!.state === "reused").toBe(
          secondPlan.state === "reused",
        );
        if (secondPlan.state === "reused") expect(second).toEqual([]);
        expect(new Set(second.map((unit) => unit.cacheKey)).size).toBe(second.length);
        for (const unit of second) expect(after.has(unit.cacheKey)).toBe(false);
      }),
  ),
  "a-failed-admission-says-what-failed": property(
    {
      cell: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5 })),
      seed: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4_000_000_000 })),
      run: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 25 })),
      detail: Schema.Boolean,
      alsoFailed: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 40 })),
      stillPending: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 40 })),
    },
    ({ cell, seed, run, detail, alsoFailed, stillPending }) =>
      Effect.sync(() => {
        const escape = String.fromCharCode(27);
        const journey = "upgrade.unknown-release";
        const file = "journeys/test/upgrade.journey.ts";
        const message = "rehearsal: this journey fails by construction under starvation";
        const lines = admissionFailureLines({
          journeys: [
            {
              journey,
              ...(detail
                ? { detail: `\n${escape}[31m${message}${escape}[39m\n    at x.ts:1` }
                : {}),
            },
          ],
          output: `${escape}[31m   ${escape}[31m×${escape}[31m ${journey}: refused [install.upgrade/unknown-release-refused]${escape}[39m\nother\n`,
        });
        for (const line of lines) expect(line.includes(escape)).toBe(false);
        expect(lines[0]).toBe(
          detail
            ? `${journey}: ${message}`
            : `× ${journey}: refused [install.upgrade/unknown-release-refused]`,
        );
        const key = "a".repeat(64);
        const failure = `run ${run} seed ${seed}: ${lines.join(" | ")}`;
        const plan = {
          admission: [
            {
              kind: "journeys",
              file,
              journey,
              key,
              units: 6,
              done: 0,
              failed: [],
              unfinishable: [],
              state: "pending",
            },
          ],
          admissionUnits: { now: [], later: [], deferred: 0 },
          admissionBudget: { units: 384, set: false, variable: "GATE_ADMISSION_UNITS" },
        } as unknown as GatePlan;
        const [result] = admissionResults(plan, [
          {
            kind: "journeys",
            file,
            key: "u".repeat(64),
            cacheKey: "gate-adm-v2-journeys-u-c0-p0",
            plannedRuns: 25,
            cell,
            part: 1,
            outcome: "failed",
            runs: run,
            failedRuns: 1,
            durationMs: 60_000,
            commit: "c".repeat(40),
            recordedAt: "2026-11-27T10:00:00.000Z",
            failure,
            journeys: [{ journey, key, runs: run, failedRuns: 1, longestMs: 1_000 }],
          },
        ]);
        const words = `${[1, 1, 4, 4, 9, 9][cell]} worker${cell < 2 ? "" : "s"}, ${cell % 2 === 1 ? "CPU-starved" : "idle"}`;
        expect(result!.state).toBe("failed");
        const everyRun = run === 1 && cell % 2 === 0;
        expect(result!.detail).toContain(`cell ${cell} (${words}) part 1`);
        expect(result!.detail!.includes(escape)).toBe(false);
        expect(result!.reproduce).toContain(
          `--members ${journey} --cell ${cell} --runs 1 --seed ${seed}`,
        );
        expect(result!.reproduce).toContain(
          `the failing run of cell ${cell} (${words}) with its seed`,
        );
        expect(result!.reproduce).not.toContain("<cell>");
        const commit = "c".repeat(40);
        const report: GateReport = {
          schema: "executor-gate/v1",
          commits: { head: commit, base: commit, tested: commit },
          tree: commit,
          platform: { os: "linux", arch: "x64", node: "24", bun: "1", cpus: 16 },
          startedAt: "2026-11-27T10:00:00.000Z",
          totalMs: 1,
          steps: [],
          admissions: [result!],
          proofCode: { touched: false, paths: [] },
          verdict: "fail",
        };
        const [cause] = causesOf({
          report,
          runUrl: "https://forge.invalid/runs/1",
          bundle: undefined,
        }).causes;
        expect(cause!.reproduce).toBe(result!.reproduce);
        expect(cause!.error).toContain(
          everyRun ? "every run failed, the idle ones included" : detail ? message : "refused",
        );
        const status = proofStatus({
          verdictFrom: "gate",
          gate: manifestGateOf(report),
          counts: { planned: 1, passed: 0, failed: 1 },
          plan: undefined,
        } as unknown as ProofManifest).description;
        expect(status).toContain("1 admission failed");
        expect(status).not.toContain("still to earn");
        const many = proofStatus({
          verdictFrom: "gate",
          gate: manifestGateOf({
            ...report,
            admissions: [
              ...Array.from({ length: stillPending }, (_, index) => ({
                ...result!,
                journey: `pending.${index}`,
                state: "pending" as const,
              })),
              result!,
              ...Array.from({ length: alsoFailed }, (_, index) => ({
                ...result!,
                journey: `failed.${index}`,
              })),
            ],
          }),
          counts: { planned: 1, passed: 0, failed: 1 },
          plan: undefined,
        } as unknown as ProofManifest).description;
        expect(many).toContain(`${alsoFailed + 1} admission${alsoFailed === 0 ? "" : "s"} failed`);
        if (stillPending === 0) expect(many).not.toContain("still to earn");
        else
          expect(many).toContain(
            `${stillPending} admission${stillPending === 1 ? "" : "s"} still to earn`,
          );
      }),
  ),
  "backlog-units-are-found-next-run": property(
    {
      units: Schema.Array(
        Schema.Struct({
          outcome: Schema.Literals(["passed", "failed"]),
          cell: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 11 })),
          runs: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 25 })),
        }),
      ).check(Schema.isBetweenLength(1, 6)),
    },
    ({ units }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const reports = yield* fs.makeTempDirectoryScoped({ prefix: "backlog-reports-" });
          const known = yield* fs.makeTempDirectoryScoped({ prefix: "backlog-known-" });
          const planned = units.map((unit, index) => ({
            kind: "tests" as const,
            file: `f${index}.test.ts`,
            key: `k${index}`,
            cell: unit.cell,
            part: 0,
            runs: unit.runs,
            estimatedMs: 60_000,
            cacheKey: `gate-adm-v2-tests-k${index}-c${unit.cell}-p0`,
          }));
          for (const [index, unit] of units.entries()) {
            const directory = path.join(reports, `gate-backlog-${index}-attempt-1`);
            yield* fs.makeDirectory(directory, { recursive: true });
            yield* fs.writeFileString(
              path.join(directory, "admission-unit.json"),
              Schema.encodeSync(AdmissionUnitResultJson)({
                kind: "tests",
                file: planned[index]!.file,
                key: planned[index]!.key,
                cacheKey: planned[index]!.cacheKey,
                plannedRuns: unit.runs,
                cell: unit.cell,
                part: 0,
                outcome: unit.outcome,
                runs: unit.runs,
                failedRuns: unit.outcome === "failed" ? 1 : 0,
                durationMs: 60_000,
                commit: "c".repeat(40),
                recordedAt: "2026-11-27T05:00:00.000Z",
              }),
            );
          }
          expect(yield* recordBacklogUnits(reports, known)).toBe(units.length);
          const scheduled = scheduleAdmission(
            planned.map((unit) => ({
              kind: unit.kind,
              file: unit.file,
              key: unit.key,
              units: [unit],
            })),
            readFinishedUnits(known),
            304,
          );
          expect([...scheduled.units.now, ...scheduled.units.later]).toEqual([]);
          for (const [index, unit] of units.entries())
            expect(scheduled.plans[index]!.state).toBe(
              unit.outcome === "passed" ? "reused" : "failed",
            );
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    { runs: 20 },
  ),
});
