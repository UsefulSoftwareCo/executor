import type { JourneyOutcome, ProductDeath } from "../../contracts/gate.ts";
import {
  workerDeathLine,
  workerDeathReason,
  type WorkerDeath,
} from "../../../../lab/src/contracts/worker-death.ts";

export type LabTest = {
  readonly name: string;
  readonly state: string;
  readonly errors: ReadonlyArray<string>;
};

export type LabRun = {
  readonly tests: ReadonlyArray<LabTest>;
  readonly modulesFailed: ReadonlyArray<{
    readonly file: string;
    readonly errors: ReadonlyArray<string>;
  }>;
};

const ansi = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "gu");

const firstLine = (text: string) =>
  text
    .split("\n")
    .find((line) => line.trim() !== "")
    ?.trim() ?? "";

export const parseLabRun = (text: string): LabRun | undefined => {
  try {
    const parsed = JSON.parse(text) as Partial<LabRun>;
    return { tests: parsed.tests ?? [], modulesFailed: parsed.modulesFailed ?? [] };
  } catch {
    return undefined;
  }
};

export const withTestResults = (
  outcomes: ReadonlyArray<JourneyOutcome>,
  run: LabRun | undefined,
): ReadonlyArray<JourneyOutcome> =>
  outcomes.map((outcome) => {
    if (outcome.status !== "passed" || run === undefined) return outcome;
    const test = run.tests.find((candidate) => candidate.name.startsWith(`${outcome.journey}:`));
    if (test === undefined || test.state !== "failed") return outcome;
    const error = firstLine(test.errors[0] ?? "the test failed with no error");
    return {
      ...outcome,
      status: "failed",
      detail: `the journey passed its own steps, then its test failed: ${error}`,
    };
  });

const startFailure = /\b(\w*(?:StartFailed|SelfHostFailed|NotReady)\w*)\b:?\s+(.+)$/u;

export const productFailureOf = (input: {
  readonly side: "after" | "before";
  readonly buildCode: number;
  readonly buildLog: string;
  readonly runCode: number;
  readonly runLog: string;
  readonly outcomes: ReadonlyArray<JourneyOutcome>;
  readonly run: LabRun | undefined;
  readonly startLog?: string;
}) => {
  const product = input.side === "after" ? "the change's product" : "the base's product";
  if (input.buildCode !== 0) {
    const error = input.buildLog
      .replace(ansi, "")
      .split("\n")
      .reverse()
      .find((line) => /error|failed|exited/iu.test(line));
    return `${product} did not build${error === undefined ? "" : `: ${error.trim().slice(0, 300)}`}`;
  }
  if (input.runCode === -1 || input.outcomes.length === 0) return undefined;
  if (input.outcomes.some((outcome) => outcome.status !== "not-run")) return undefined;
  const named = input.runLog
    .replace(ansi, "")
    .split("\n")
    .map((line) => startFailure.exec(line.trim()))
    .find((match) => match !== null);
  const module = input.run?.modulesFailed[0]?.errors[0];
  const logged = input.startLog
    ?.replace(ansi, "")
    .split("\n")
    .map((line) => line.trim())
    .find((line) => /^\w*Error:\s/u.test(line));
  const named_ =
    named !== undefined && named !== null
      ? `${named[1]}: ${named[2]!.replace(/\s*Log: \S+\s*$/u, "").slice(0, 240)}`
      : undefined;
  const error =
    named_ !== undefined
      ? `${named_}${logged === undefined ? "" : `; its log says ${logged.slice(0, 200)}`}`
      : module !== undefined
        ? firstLine(module).slice(0, 300)
        : "the test run left no journey a result";
  return `${product} did not start, so none of this machine's journeys ran (${error})`;
};

export const startLogPathOf = (runLog: string) =>
  /\bLog: (\S+)/u.exec(runLog.replace(ansi, ""))?.[1];

export type JourneyTime = {
  readonly journey: string;
  readonly startedAtMs: number;
  readonly durationMs: number;
};

export const withWorkerDeaths = (
  outcomes: ReadonlyArray<JourneyOutcome>,
  times: ReadonlyArray<JourneyTime>,
  deaths: ReadonlyArray<WorkerDeath>,
): {
  readonly outcomes: ReadonlyArray<JourneyOutcome>;
  readonly died: ReadonlyArray<ProductDeath>;
} => {
  const first = deaths.reduce<WorkerDeath | undefined>(
    (earliest, death) => (earliest === undefined || death.atMs < earliest.atMs ? death : earliest),
    undefined,
  );
  if (first === undefined) return { outcomes, died: [] };
  const died = deaths.map((death): ProductDeath => {
    const running = times
      .filter(
        (time) =>
          time.startedAtMs <= death.atMs && death.atMs <= time.startedAtMs + time.durationMs,
      )
      .map((time) => time.journey);
    return {
      worker: death.worker,
      at: new Date(death.atMs).toISOString(),
      reason: workerDeathReason(death),
      running,
      cause: workerDeathLine(death, running),
    };
  });
  return {
    died,
    outcomes: outcomes.map((outcome) => {
      const time = times.find((candidate) => candidate.journey === outcome.journey);
      if (
        outcome.status !== "failed" ||
        time === undefined ||
        time.startedAtMs + time.durationMs < first.atMs
      )
        return outcome;
      const { failedAt: _, ...rest } = outcome;
      return {
        ...rest,
        detail: `failed while Cloud's ${first.worker} was being replaced, or after it (it died at ${new Date(first.atMs).toISOString()}), so this is Cloud failing under load, not a checkpoint to re-record${outcome.detail === undefined ? "" : `; the journey's own failure:\n${outcome.detail}`}`,
      };
    }),
  };
};
