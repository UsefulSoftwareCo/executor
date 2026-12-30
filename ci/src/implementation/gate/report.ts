import type { GateReport, GateVerdict, StepResult, Timeline } from "../../contracts/gate.ts";
import { clockStartOf } from "./attempt-clock.ts";
import {
  clipText,
  manifestBounds,
  proofCodeSummaryOf,
  type ManifestGate,
} from "../../contracts/proof-manifest.ts";

export const stepPassed = (step: StepResult) =>
  step.outcome === "passed" || (step.outcome === "reused" && step.reusedOutcome === "passed");

export const blocks = (step: StepResult) => step.blocking !== false;

export const verdictOf = (report: Pick<GateReport, "steps" | "tests">): GateVerdict => {
  if (!report.steps.filter(blocks).every(stepPassed)) return "fail";
  if (report.tests !== undefined && (report.tests.failed > 0 || report.tests.breaches.length > 0))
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
  for (const run of report.journeys ?? [])
    lines.push(
      `  journeys on ${short(run.commit)} machine ${run.shard}: ${run.outcomes.filter((outcome) => outcome.status === "passed").length}/${run.outcomes.length} passed${run.seed === undefined ? "" : `, seed ${run.seed}`}`,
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
      `Journeys on \`${short(run.commit)}\` (machine ${run.shard}): ${run.outcomes.filter((outcome) => outcome.status === "passed").length} of ${run.outcomes.length} passed · build ${seconds(run.buildMs)}, run ${seconds(run.runMs)} · ${run.isolation}`,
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
  const runs = report.journeys ?? [];
  const outcomes = runs.flatMap((run) => run.outcomes);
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
    admissions: { byState: [], open: [], openCount: 0 },
    journeys:
      runs.length === 0
        ? []
        : [
            {
              side: "after",
              commit: runs[0]!.commit,
              machines: runs.length,
              passed: outcomes.filter((outcome) => outcome.status === "passed").length,
              total: outcomes.length,
              slowestRunMs: Math.max(0, ...runs.map((run) => run.runMs)),
            },
          ],
    proofCode: proofCodeSummaryOf(report.proofCode),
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
