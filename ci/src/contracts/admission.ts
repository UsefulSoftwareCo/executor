import { createHash } from "node:crypto";
export const admissionWorkerCounts = (cpus: number) => [1, 4, cpus] as const;

export const admissionLoads = ["idle", "cpu-starved"] as const;
export type AdmissionLoad = (typeof admissionLoads)[number];

export const admissionZones = [
  { tz: "UTC", lang: "C.UTF-8" },
  { tz: "Pacific/Chatham", lang: "de_DE.UTF-8" },
] as const;

export type AdmissionCell = {
  readonly workers: number;
  readonly load: AdmissionLoad;
  readonly tz: string;
  readonly lang: string;
};

export const admissionMatrix = (cpus: number): ReadonlyArray<AdmissionCell> =>
  admissionWorkerCounts(cpus).flatMap((workers) =>
    admissionLoads.flatMap((load) => admissionZones.map((zone) => ({ workers, load, ...zone }))),
  );

export const journeyAdmissionMatrix: ReadonlyArray<AdmissionCell> = [1, 4, 9].flatMap((workers) =>
  admissionLoads.map((load) => ({ workers, load, tz: "UTC", lang: "C.UTF-8" })),
);

export const cellOfSlot = (matrix: ReadonlyArray<AdmissionCell>, slot: number) =>
  matrix[slot % matrix.length];

export const starvedCpus = 2;
export const starvedSpinners = 4;
export const starvedTimeScale = 6;

export const cellParallelism = (cell: AdmissionCell, cpus: number) =>
  cell.load === "cpu-starved"
    ? Math.max(1, Math.floor(cpus / starvedCpus))
    : Math.max(1, Math.floor(cpus / Math.max(2, cell.workers)));

export const journeyCellParallelism = (cell: AdmissionCell, cpus: number) =>
  cell.load === "cpu-starved"
    ? Math.max(1, Math.floor(cpus / starvedCpus))
    : Math.max(1, Math.floor(cpus / 4));

export const hostedCloudsAtOnce = 4;

export const parallelismOf = (
  kind: "tests" | "hosted" | "journeys",
  cell: AdmissionCell,
  cpus: number,
) =>
  kind === "journeys"
    ? journeyCellParallelism(cell, cpus)
    : kind === "hosted"
      ? Math.min(hostedCloudsAtOnce, cellParallelism(cell, cpus))
      : cellParallelism(cell, cpus);

export const describeCell = (cell: AdmissionCell) =>
  `workers=${cell.workers} load=${cell.load} TZ=${cell.tz} LANG=${cell.lang}`;

export const admissionRunSeed = (unitKey: string, run: number) =>
  createHash("sha256")
    .update(JSON.stringify([unitKey, run]))
    .digest()
    .readUInt32BE(0) & 0x7fffffff;

export const admissionSeedNote = (input: {
  readonly unitKey: string;
  readonly replay: number | undefined;
  readonly inherited: string | undefined;
}) =>
  input.replay !== undefined
    ? `admission: every run replays seed ${input.replay}, given with --seed${input.inherited === undefined ? "" : `; LAB_SEED=${input.inherited} from the environment is ignored`}\n`
    : `admission: run N's seed is derived from this unit (${input.unitKey}) and N, so each run has its own order and the same unit gives the same orders again${input.inherited === undefined ? "" : `; LAB_SEED=${input.inherited} from the environment is ignored`}\n`;

export const unitDeadlineMs = (input: {
  readonly budgetMs: number | undefined;
  readonly endsAtMs: number | undefined;
  readonly nowMs: number;
}) => {
  if (input.endsAtMs === undefined) return { deadlineMs: input.budgetMs, byClock: false };
  const clockMs = Math.max(0, input.endsAtMs - input.nowMs);
  if (input.budgetMs !== undefined && input.budgetMs <= clockMs)
    return { deadlineMs: input.budgetMs, byClock: false };
  return { deadlineMs: clockMs, byClock: true };
};

export const memoryRefusalExitCode = 75;

export type JourneyRunEnd =
  | { readonly kind: "passed" }
  | { readonly kind: "failed" }
  | { readonly kind: "refused for memory" };

export const journeyRunEndOf = (exitCode: number): JourneyRunEnd =>
  exitCode === 0
    ? { kind: "passed" }
    : exitCode === memoryRefusalExitCode
      ? { kind: "refused for memory" }
      : { kind: "failed" };

export const admissionRunFailures = (input: {
  readonly exitCode: number;
  readonly lines: ReadonlyArray<string>;
  readonly died: ReadonlyArray<string>;
}): ReadonlyArray<string> =>
  input.died.length > 0
    ? [...input.died, ...input.lines]
    : input.exitCode === 0
      ? []
      : input.lines.length > 0
        ? input.lines
        : [`exit ${input.exitCode}`];

export const cellWords = (cell: AdmissionCell) =>
  `${cell.workers} worker${cell.workers === 1 ? "" : "s"}, ${cell.load === "cpu-starved" ? "CPU-starved" : "idle"}`;

const colours = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "gu");

export const withoutColours = (text: string) => text.replace(colours, "");

export const admissionFailureLines = (input: {
  readonly journeys: ReadonlyArray<{ readonly journey: string; readonly detail?: string }>;
  readonly output: string;
}): ReadonlyArray<string> => {
  const own = input.journeys.flatMap((entry) => {
    const line = withoutColours(entry.detail ?? "")
      .split("\n")
      .map((candidate) => candidate.trim())
      .find((candidate) => candidate !== "");
    return line === undefined ? [] : [`${entry.journey}: ${line.slice(0, 300)}`];
  });
  const runner = withoutColours(input.output)
    .split("\n")
    .filter((line) =>
      / FAIL |×|was skipped|Unhandled|tried to reach|^bun run journeys: /u.test(line),
    )
    .map((line) => line.trim());
  return [...own, ...runner].slice(0, 8);
};
