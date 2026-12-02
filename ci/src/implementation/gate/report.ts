import type { GateReport, GateVerdict, StepResult, Timeline } from "../../contracts/gate.ts";
import { clockStartOf } from "./attempt-clock.ts";
import { admissionProgressOf } from "./plan-render.ts";
import {
  clipText,
  manifestBounds,
  proofCodeSummaryOf,
  type ManifestGate,
} from "../../contracts/proof-manifest.ts";

export const stepPassed = (step: StepResult) =>
  step.outcome === "passed" || (step.outcome === "reused" && step.reusedOutcome === "passed");

export const blocks = (step: StepResult) => step.blocking !== false;

export const verdictOf = (
  report: Pick<GateReport, "steps" | "tests" | "admissions">,
): GateVerdict => {
  if (!report.steps.filter(blocks).every(stepPassed)) return "fail";
  if (report.tests !== undefined && (report.tests.failed > 0 || report.tests.breaches.length > 0))
    return "fail";
  if (
    (report.admissions ?? []).some(
      (admission) =>
        admission.state !== "reused" &&
        admission.state !== "admitted" &&
        admission.state !== "awaits-owner",
    )
  )
    return "fail";
  return "pass";
};

export const listPaths = (paths: ReadonlyArray<string>, shown = 8) =>
  paths.length <= shown
    ? paths.join(", ")
    : `${paths.slice(0, shown).join(", ")} and ${paths.length - shown} more`;

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const short = (sha: string) => sha.slice(0, 10);

const outcomeWord = (step: StepResult) =>
  step.outcome === "reused"
    ? `reused ${step.reusedOutcome === "passed" ? "pass" : "FAIL"}`
    : step.outcome === "passed"
      ? "pass"
      : step.outcome === "failed"
        ? "FAIL"
        : "not run";

const outcomeIcon = (step: StepResult) =>
  stepPassed(step) ? "✅" : step.outcome === "not-run" ? "⚪" : "❌";

export const failureGuidance = (report: GateReport) => {
  const lines: Array<string> = [];
  for (const step of report.steps.filter((candidate) => !stepPassed(candidate))) {
    lines.push(
      `✗ ${step.title} (${outcomeWord(step)}${blocks(step) ? "" : ", does not fail the gate"})`,
    );
    if (step.next !== undefined) lines.push(`  next: ${step.next}`);
    if (step.log !== undefined) lines.push(`  log: ${step.log} in the gate's output directory`);
  }
  for (const failure of report.tests?.failures ?? []) {
    lines.push(`✗ test ${failure.file} › ${failure.name}`);
    for (const error of failure.errors.slice(0, 2))
      lines.push(`  ${error.split("\n").slice(0, 6).join("\n  ")}`);
    lines.push(`  replay: ${failure.replay}`);
  }
  for (const breach of report.tests?.breaches ?? []) lines.push(`✗ ${breach}`);
  const pendingJourneys = new Map<string, Array<string>>();
  for (const admission of report.admissions ?? [])
    if (admission.state === "pending" && admission.journey !== undefined)
      pendingJourneys.set(admission.file, [
        ...(pendingJourneys.get(admission.file) ?? []),
        admission.journey,
      ]);
    else if (admission.state !== "reused" && admission.state !== "admitted")
      lines.push(
        `✗ admission of ${admission.kind} ${admission.state === "unfinishable" ? "cannot finish" : admission.state} for ${admission.journey === undefined ? admission.file : `journey ${admission.journey} of ${admission.file}`}${admission.detail === undefined ? "" : `: ${admission.detail}`}`,
        `  reproduce: ${admission.reproduce}`,
      );
  for (const [file, journeys] of pendingJourneys)
    lines.push(
      `✗ admission of journeys pending for ${journeys.length} journey${journeys.length === 1 ? "" : "s"} of ${file}, each admitted on its own: ${journeys.join(", ")}`,
    );
  if ((report.admissions ?? []).some((admission) => admission.state === "pending"))
    lines.push(
      'Admission continues on the next push or with "re-run all jobs". Re-running only the gate job judges this run\'s results again and schedules no admission.',
    );
  return lines;
};

export const renderText = (report: GateReport) => {
  const lines = [
    "",
    `gate ${report.verdict === "pass" ? "PASSED" : "FAILED"} for ${short(report.commits.tested)} (head ${short(report.commits.head)}, base ${short(report.commits.base)}) in ${seconds(report.totalMs)}`,
    ...(report.late === undefined ? [] : [`LATE: ${report.late}.`]),
    ...(report.inputs === undefined ? [] : [`INPUTS: ${report.inputs}.`]),
  ];
  if (report.proofCode.touched)
    lines.push(
      `!! This change touches the code that produces proof: ${listPaths(report.proofCode.paths)}`,
    );
  for (const step of report.steps)
    lines.push(
      `  ${outcomeWord(step).padEnd(12)} ${step.title.padEnd(22)} ${step.outcome === "reused" ? `(${seconds(step.reusedFrom?.durationMs ?? 0)} at ${short(step.reusedFrom?.commit ?? "")})` : seconds(step.durationMs)}`,
    );
  if (report.tests !== undefined)
    lines.push(
      `  tests: ${report.tests.passed} passed, ${report.tests.failed} failed, seed ${report.tests.seed} (replay all: ${report.tests.replay})`,
    );
  const progress = admissionProgressOf(report.admissions ?? []);
  if (progress.length > 0) lines.push(`  admission progress: ${progress}`);
  for (const admission of report.admissions ?? [])
    lines.push(
      `  admission of ${admission.kind} ${admission.file}: ${admission.state}, ${admission.passes === undefined ? "" : `${admission.passes.earned} of ${admission.passes.required} passes earned, `}${admission.done} of ${admission.units} units finished, ${admission.ranHere} here`,
    );
  for (const run of report.journeys ?? [])
    lines.push(
      `  journeys on ${run.side === "after" ? "head" : "base"} ${short(run.commit)} machine ${run.shard}: ${run.outcomes.filter((outcome) => outcome.status === "passed").length}/${run.outcomes.length} passed${run.seed === undefined ? "" : `, seed ${run.seed}`}`,
    );
  const guidance = failureGuidance(report);
  if (guidance.length > 0) lines.push("", "What to do next:", ...guidance);
  return lines.join("\n");
};

const cell = (text: string) => text.replaceAll("|", "\\|").replaceAll("\n", " ");

export const renderMarkdown = (report: GateReport) => {
  const lines = [
    `### ${report.verdict === "pass" ? "✅ gate passed" : "❌ gate failed"} · ${seconds(report.totalMs)}`,
    "",
    ...(report.late === undefined ? [] : [`> [!WARNING]`, `> Late: ${clipText(report.late)}.`, ""]),
    ...(report.inputs === undefined
      ? []
      : [`> [!WARNING]`, `> Machine inputs: ${clipText(report.inputs)}.`, ""]),
    `Tested \`${short(report.commits.tested)}\` · head \`${short(report.commits.head)}\` · base \`${short(report.commits.base)}\` · ${report.platform.os}/${report.platform.arch} ${report.platform.cpus} CPUs, node ${report.platform.node}, bun ${report.platform.bun}`,
  ];
  if (report.proofCode.touched)
    lines.push(
      "",
      "> [!CAUTION]",
      `> This change touches the code that produces proof (${listPaths(report.proofCode.paths)}). The proof below was produced by the changed code; review that code before trusting it.`,
    );
  lines.push("", "| | Step | Result | Time | Reproduce |", "|---|---|---|---|---|");
  for (const step of report.steps)
    lines.push(
      `| ${outcomeIcon(step)} | ${cell(step.title)} | ${outcomeWord(step)}${step.outcome === "reused" ? ` from \`${short(step.reusedFrom?.commit ?? "")}\`` : ""} | ${step.outcome === "reused" ? `0 s (was ${seconds(step.reusedFrom?.durationMs ?? 0)})` : seconds(step.durationMs)} | \`${cell(step.reproduce)}\` |`,
    );
  if (report.tests !== undefined)
    lines.push(
      "",
      `Tests: ${report.tests.passed} passed, ${report.tests.failed} failed · seed \`${report.tests.seed}\` · TZ ${report.tests.timeZone} · ${report.tests.locale}`,
    );
  for (const run of report.journeys ?? [])
    lines.push(
      "",
      `Journeys on ${run.side === "after" ? "head" : "base"} \`${short(run.commit)}\` (machine ${run.shard}): ${run.outcomes.filter((outcome) => outcome.status === "passed").length} of ${run.outcomes.length} passed · build ${seconds(run.buildMs)}, run ${seconds(run.runMs)} · ${run.isolation}`,
    );
  const guidance = failureGuidance(report);
  if (guidance.length > 0) lines.push("", "```", ...guidance, "```");
  for (const step of report.steps.filter((candidate) => !stepPassed(candidate) && candidate.tail))
    lines.push(
      "",
      `<details><summary>${cell(step.title)}: last lines</summary>`,
      "",
      "```",
      ...(step.tail ?? "")
        .split("\n")
        .slice(-summaryTailLines)
        .map((line) => clipText(line, 300)),
      "```",
      "</details>",
    );
  return fitSummary(lines);
};

export const summaryBudgetBytes = 512 * 1024;
const summaryTailLines = 60;

const fitSummary = (lines: ReadonlyArray<string>) => {
  const cut = [
    "```",
    "",
    "The rest of this summary is in the run's gate-report artifact (report.json), which holds the full report.",
  ];
  const room = summaryBudgetBytes - cut.reduce((sum, line) => sum + Buffer.byteLength(line) + 1, 0);
  const kept: Array<string> = [];
  let used = 0;
  let fenced = false;
  for (const line of lines.map((line) => clipText(line, 2_000))) {
    const bytes = Buffer.byteLength(line) + 1;
    if (used + bytes > room) {
      kept.push(...(fenced ? cut : cut.slice(1)));
      break;
    }
    kept.push(line);
    used += bytes;
    if (line.startsWith("```")) fenced = !fenced;
  }
  return kept.join("\n");
};

export const manifestGateOf = (report: GateReport): ManifestGate => {
  const failing = report.steps.filter((step) => !stepPassed(step));
  const admissions = report.admissions ?? [];
  const byState = new Map<string, number>();
  for (const admission of admissions)
    byState.set(admission.state, (byState.get(admission.state) ?? 0) + 1);
  const open = admissions
    .filter((admission) => admission.state !== "reused" && admission.state !== "admitted")
    .toSorted(
      (left, right) => Number(left.state === "pending") - Number(right.state === "pending"),
    );
  const sides = [...new Set((report.journeys ?? []).map((run) => run.side))];
  return {
    verdict: report.verdict,
    totalMs: report.totalMs,
    steps: failing.slice(0, manifestBounds.listed).map((step) => ({
      title: clipText(step.title, 200),
      outcome:
        step.outcome === "reused"
          ? step.reusedOutcome === "passed"
            ? "passed"
            : "failed"
          : step.outcome,
      blocking: blocks(step),
      durationMs: step.durationMs,
      reproduce: clipText(step.reproduce),
      ...(step.next === undefined ? {} : { next: clipText(step.next) }),
    })),
    stepCount: report.steps.length,
    failingStepCount: failing.length,
    ...(report.tests === undefined
      ? {}
      : {
          tests: {
            passed: report.tests.passed,
            failed: report.tests.failed,
            files: report.tests.files.length,
            seed: report.tests.seed,
            replay: clipText(report.tests.replay),
            failures: report.tests.failures.slice(0, manifestBounds.listed).map((failure) => ({
              file: clipText(failure.file, 200),
              name: clipText(failure.name, 200),
              error: clipText((failure.errors[0] ?? "").split("\n")[0] ?? ""),
              replay: clipText(failure.replay),
            })),
            failureCount: report.tests.failures.length,
            breaches: report.tests.breaches.length,
          },
        }),
    admissions: {
      byState: [...byState].map(([state, count]) => ({ state, count })),
      open: open.slice(0, manifestBounds.listed).map((admission) => ({
        kind: admission.kind,
        file: clipText(admission.file, 200),
        ...(admission.journey === undefined ? {} : { journey: clipText(admission.journey, 200) }),
        state: admission.state,
        done: admission.done,
        units: admission.units,
        failedRuns: admission.failedRuns,
        reproduce: clipText(admission.reproduce),
        ...(admission.detail === undefined ? {} : { detail: clipText(admission.detail) }),
      })),
      openCount: open.length,
    },
    journeys: sides.map((side) => {
      const runs = (report.journeys ?? []).filter((run) => run.side === side);
      const outcomes = runs.flatMap((run) => run.outcomes);
      return {
        side,
        commit: runs[0]?.commit ?? "",
        machines: runs.length,
        passed: outcomes.filter((outcome) => outcome.status === "passed").length,
        total: outcomes.length,
        slowestRunMs: Math.max(0, ...runs.map((run) => run.runMs)),
        ...(side === "before" && runs.some((run) => run.productFailed !== undefined)
          ? {
              notStarted: runs
                .filter((run) => run.productFailed !== undefined)
                .slice(0, manifestBounds.listed)
                .map((run) => ({
                  machine: run.shard,
                  error: baseFailureCause(run.productFailed!),
                })),
            }
          : {}),
        ...(side === "before" && runs.some((run) => (run.productDied ?? []).length > 0)
          ? {
              productDied: runs
                .filter((run) => (run.productDied ?? []).length > 0)
                .slice(0, manifestBounds.listed)
                .map((run) => ({
                  machine: run.shard,
                  cause: clipText(run.productDied![0]!.cause, 240),
                })),
            }
          : {}),
      };
    }),
    proofCode: proofCodeSummaryOf(report.proofCode),
    ...(report.counts === undefined
      ? {}
      : { counts: { ...report.counts, because: clipText(report.counts.because) } }),
  };
};

const instant = (value: string | null | undefined) =>
  value === null || value === undefined ? undefined : Date.parse(value);

const kindOf = (name: string) =>
  name
    .replace(/\s*\d+.*$/u, "")
    .replace(/\s*\(.*$/u, "")
    .trim();

export const lateCause = (input: {
  readonly timeline: Timeline;
  readonly decidedAt: number;
  readonly limitMs: number;
}): string | undefined => {
  const pushed = instant(clockStartOf(input.timeline));
  if (pushed === undefined) return undefined;
  const took = input.decidedAt - pushed;
  if (took <= input.limitMs) return undefined;
  const waited = input.timeline.jobs.filter(
    (job) => job.name !== "gate" && job.name !== "proof" && instant(job.completedAt) !== undefined,
  );
  const seconds = (ms: number) => `${Math.round(ms / 1000)} s`;
  const head = `the verdict came ${seconds(took)} after ${input.timeline.clock?.from === "re-run" ? `re-run attempt ${input.timeline.clock.attempt} started` : "the push"}, past its ${seconds(input.limitMs)}`;
  if (waited.length === 0) return `${head}; no job it waited for has a recorded end`;
  const last = waited.reduce((latest, job) =>
    instant(job.completedAt)! > instant(latest.completedAt)! ? job : latest,
  );
  const durationOf = (step: {
    readonly startedAt: string | null;
    readonly completedAt: string | null;
  }) => (instant(step.completedAt) ?? 0) - (instant(step.startedAt) ?? 0);
  const peers = waited.filter((job) => job !== last && kindOf(job.name) === kindOf(last.name));
  const typicalOf = (name: string) => {
    const times = peers
      .flatMap((job) => job.steps.filter((step) => step.name === name).map(durationOf))
      .toSorted((left, right) => left - right);
    return times.length === 0 ? undefined : times[Math.floor((times.length - 1) / 2)]!;
  };
  const excessOf = (step: (typeof last.steps)[number]) =>
    durationOf(step) - (typicalOf(step.name) ?? 0);
  const worst = last.steps.reduce<(typeof last.steps)[number] | undefined>(
    (chosen, step) => (chosen === undefined || excessOf(step) > excessOf(chosen) ? step : chosen),
    undefined,
  );
  const ended = `the last job it waited for, ${last.name}, ended ${seconds(instant(last.completedAt)! - pushed)} after the push`;
  if (worst === undefined) return `${head}; ${ended}`;
  const typical = typicalOf(worst.name);
  return `${head}; ${ended}, and its step "${worst.name}" took ${seconds(durationOf(worst))}${typical === undefined ? "" : `, against ${seconds(typical)} on the other ${peers.length} ${kindOf(last.name)} machine${peers.length === 1 ? "" : "s"}`}`;
};

export const inputsJobName = "inputs";

export const inputsNoteOf = (timeline: Timeline) => {
  const job = timeline.jobs.find((candidate) => candidate.name === inputsJobName);
  if (job === undefined || job.conclusion === null) return undefined;
  if (job.conclusion === "success" || job.conclusion === "skipped") return undefined;
  const failed = job.steps.find((step) => step.conclusion === "failure");
  const stage =
    job.conclusion === "failure"
      ? `failed${failed === undefined ? "" : ` at its step "${failed.name}"`}`
      : `ended ${job.conclusion}`;
  return `the ${inputsJobName} job ${stage}, so what it prepares for later runs may not be saved and the next runs fetch it again; this says nothing about the commit and does not change the verdict`;
};

const ranMarker = " journeys ran (";
const logSaysMarker = "; its log says ";

const builtMarker = " did not build: ";

export const baseFailureCause = (productFailed: string) => {
  const built = productFailed.indexOf(builtMarker);
  if (built !== -1) return clipText(productFailed.slice(built + builtMarker.length), 240);
  const at = productFailed.indexOf(ranMarker);
  const inner =
    at === -1 || !productFailed.endsWith(")")
      ? productFailed
      : productFailed.slice(at + ranMarker.length, -1);
  const said = inner.lastIndexOf(logSaysMarker);
  if (said === -1) return clipText(inner, 240);
  const name = inner.slice(0, inner.indexOf(":") === -1 ? inner.length : inner.indexOf(":"));
  return clipText(`${name}, and its log says ${inner.slice(said + logSaysMarker.length)}`, 240);
};
