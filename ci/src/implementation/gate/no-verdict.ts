import { notRunNext } from "../../contracts/verdict.ts";
import type { Timeline } from "../../contracts/gate.ts";

type TimelineJob = Timeline["jobs"][number];

export const commandStepOf = (job: string) =>
  job === "checks" || job === "tests"
    ? "Gate steps"
    : job === "hosted"
      ? "Hosted tests"
      : job.startsWith("journeys ")
        ? "Journeys"
        : job.startsWith("admission")
          ? "Admission unit"
          : undefined;

export type Unprepared = {
  readonly job: string;
  readonly id: number | undefined;
  readonly step: string;
  readonly command: string;
};

export const unpreparedOf = (job: TimelineJob): Unprepared | undefined => {
  const command = commandStepOf(job.name);
  if (command === undefined || job.conclusion !== "failure") return undefined;
  const at = job.steps.findIndex((step) => step.name === command);
  const commandStep = at === -1 ? undefined : job.steps[at];
  if (
    commandStep !== undefined &&
    commandStep.startedAt !== null &&
    commandStep.conclusion !== "skipped"
  )
    return undefined;
  const failed = job.steps
    .slice(0, at === -1 ? job.steps.length : at)
    .find((step) => step.conclusion === "failure");
  if (failed === undefined) return undefined;
  return { job: job.name, id: job.id, step: failed.name, command };
};

export type MissingMachine = { readonly label: string; readonly jobPrefix: string };

export type NoVerdictMachine = Unprepared & { readonly label: string };

export const noVerdictOf = (input: {
  readonly missing: ReadonlyArray<MissingMachine>;
  readonly timeline: Timeline | undefined;
  readonly failedElsewhere: boolean;
}): ReadonlyArray<NoVerdictMachine> | undefined => {
  if (input.missing.length === 0 || input.failedElsewhere || input.timeline === undefined)
    return undefined;
  const found: Array<NoVerdictMachine> = [];
  for (const machine of input.missing) {
    const job = input.timeline!.jobs.find(
      (candidate) =>
        candidate.name === machine.jobPrefix || candidate.name.startsWith(`${machine.jobPrefix} `),
    );
    const unprepared = job === undefined ? undefined : unpreparedOf(job);
    if (unprepared === undefined) return undefined;
    found.push({ ...unprepared, label: machine.label });
  }
  return found;
};

export const noVerdictMessage = (input: {
  readonly commit: string;
  readonly unprepared: ReadonlyArray<NoVerdictMachine>;
  readonly errors: ReadonlyMap<string, string>;
}) => {
  const machines = input.unprepared.map((machine) => {
    const error = input.errors.get(machine.job);
    return `"${machine.job}" stopped at its step "${machine.step}"${error === undefined ? "" : ` (${error})`} before "${machine.command}" started, so ${machine.label} did not run`;
  });
  const count = input.unprepared.length;
  return `No verdict for ${input.commit.slice(0, 10)}: ${count === 1 ? "a machine" : `${count} machines`} could not be prepared, and nothing that ran failed. ${machines.join("; ")}. No test ran there and none failed, so nothing about this commit was judged, and nothing is recorded as failed. It is neither a pass nor a fail and not a reason to change code: ${notRunNext}.`;
};
