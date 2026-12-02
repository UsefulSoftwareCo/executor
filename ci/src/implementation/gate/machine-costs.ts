import type { JourneySide, JourneySideRun, Timeline } from "../../contracts/gate.ts";
import { clockStartOf } from "./attempt-clock.ts";
import { journeyPools, workEndsByMs, type JourneyPool } from "../../contracts/gate-paths.ts";

export type MachineCost = {
  readonly startMs: number;
  readonly setupMs: number;
  readonly fixedMs: number;
  readonly pickupMs?: number;
  readonly harnessKey?: string;
  readonly stale?: boolean;
};

export type MachineCosts = {
  readonly [Pool in JourneyPool]?: { readonly [Side in JourneySide]?: MachineCost };
};

const measuredOn = (startMs: number, setupMs: number, fixedMs: number) => ({
  startMs,
  setupMs,
  fixedMs,
});

export const defaultMachineCosts: {
  readonly [Pool in JourneyPool]: { readonly [Side in JourneySide]: MachineCost };
} = {
  local: { after: measuredOn(46_000, 20_000, 30_000), before: measuredOn(46_000, 14_000, 50_000) },
  cloud: { after: measuredOn(46_000, 17_000, 80_000), before: measuredOn(46_000, 14_000, 80_000) },
  "self-host": {
    after: measuredOn(46_000, 18_000, 95_000),
    before: measuredOn(46_000, 14_000, 105_000),
  },
  desktop: {
    after: measuredOn(46_000, 20_000, 95_000),
    before: measuredOn(46_000, 14_000, 105_000),
  },
};

export const machineCostOf = (costs: MachineCosts, pool: JourneyPool, side: JourneySide) =>
  costs[pool]?.[side] ?? defaultMachineCosts[pool][side];

export const machineStartMs = (cost: MachineCost, plannedAtMs: number | undefined) =>
  plannedAtMs !== undefined && cost.pickupMs !== undefined
    ? plannedAtMs + cost.pickupMs
    : cost.startMs;

export const staleCostMargin = 0.15;

export const journeyWallBudgetMs = (cost: MachineCost, plannedAtMs?: number) => {
  const margin = cost.stale === true ? 1 + staleCostMargin : 1;
  return (
    (workEndsByMs - machineStartMs(cost, plannedAtMs) - cost.setupMs - cost.fixedMs * margin) /
    margin
  );
};

export const machineHistoryRuns = 5;

export type MachineHistory = {
  readonly [Pool in JourneyPool]?: {
    readonly [Side in JourneySide]?: ReadonlyArray<MachineCost>;
  };
};

export const recordMachineRun = (
  history: MachineHistory,
  measured: MachineCosts,
  harnessKey?: string,
): MachineHistory => {
  const next: { [pool: string]: { [side: string]: ReadonlyArray<MachineCost> } } = {};
  for (const pool of Object.keys(journeyPools) as ReadonlyArray<JourneyPool>)
    for (const side of ["after", "before"] as const) {
      const runs = [
        ...(history[pool]?.[side] ?? []),
        ...(measured[pool]?.[side] === undefined
          ? []
          : [{ ...measured[pool]![side]!, ...(harnessKey === undefined ? {} : { harnessKey }) }]),
      ].slice(-machineHistoryRuns);
      if (runs.length > 0) next[pool] = { ...next[pool], [side]: runs };
    }
  return next as MachineHistory;
};

export const machineCostsOf = (history: MachineHistory, harnessKey?: string): MachineCosts => {
  const costs: { [pool: string]: { [side: string]: MachineCost } } = {};
  for (const [pool, sides] of Object.entries(history))
    for (const [side, runs] of Object.entries(sides ?? {})) {
      if (runs === undefined || runs.length === 0) continue;
      const pickups = runs.flatMap((run) => (run.pickupMs === undefined ? [] : [run.pickupMs]));
      costs[pool] = {
        ...costs[pool],
        [side]: {
          startMs: Math.max(...runs.map((run) => run.startMs)),
          setupMs: Math.max(...runs.map((run) => run.setupMs)),
          fixedMs: Math.max(...runs.map((run) => run.fixedMs)),
          ...(pickups.length === 0 ? {} : { pickupMs: Math.max(...pickups) }),
          ...(harnessKey !== undefined && runs.every((run) => run.harnessKey !== harnessKey)
            ? { stale: true }
            : {}),
        },
      };
    }
  return costs as MachineCosts;
};

export const shardWallMs = (
  items: ReadonlyArray<{ readonly file: string; readonly estimatedMs: number }>,
  workers: number,
) => {
  const chains = new Map<string, number>();
  for (const item of items) chains.set(item.file, (chains.get(item.file) ?? 0) + item.estimatedMs);
  const total = items.reduce((sum, item) => sum + item.estimatedMs, 0);
  return Math.max(total / workers, ...chains.values(), 0);
};

const at = (value: string | null) => (value === null ? undefined : Date.parse(value));

export const measuredMachineCosts = (input: {
  readonly timeline: Timeline;
  readonly runs: ReadonlyArray<JourneySideRun>;
}): MachineCosts => {
  const pushed = at(clockStartOf(input.timeline))!;
  const planned = input.timeline.jobs
    .find((job) => job.name === "plan")
    ?.steps.find((step) => step.name === "Plan")?.completedAt;
  const plannedAt = planned === undefined || planned === null ? undefined : at(planned);
  const found = new Map<string, Array<MachineCost>>();
  for (const job of input.timeline.jobs) {
    const match = /^journeys (after|before) (\d+) (\S+)$/u.exec(job.name);
    if (match === null || !(match[3]! in journeyPools)) continue;
    const side = match[1] as JourneySide;
    const pool = match[3] as JourneyPool;
    const step = job.steps.find((candidate) => candidate.name === "Journeys");
    const run = input.runs.find(
      (candidate) => candidate.side === side && candidate.shard === Number(match[2]),
    );
    const started = at(job.startedAt);
    const stepStarted = step === undefined ? undefined : at(step.startedAt);
    const stepEnded = step === undefined ? undefined : at(step.completedAt);
    if (run === undefined || started === undefined || stepStarted === undefined) continue;
    if (stepEnded === undefined) continue;
    const ran = run.outcomes.filter((outcome) => outcome.status === "passed");
    if (ran.length === 0 || ran.length < run.outcomes.length) continue;
    const wallMs = shardWallMs(
      ran.map((outcome) => ({
        file: outcome.file,
        estimatedMs: outcome.durationMs,
      })),
      journeyPools[pool].workers,
    );
    const key = `${pool} ${side}`;
    found.set(key, [
      ...(found.get(key) ?? []),
      {
        ...measuredOn(
          started - pushed,
          stepStarted - started,
          Math.max(0, stepEnded - stepStarted - wallMs),
        ),
        ...(plannedAt === undefined ? {} : { pickupMs: Math.max(0, started - plannedAt) }),
      },
    ]);
  }
  const costs: { [pool: string]: { [side: string]: MachineCost } } = {};
  for (const [key, measured] of found) {
    const [pool, side] = key.split(" ") as [JourneyPool, JourneySide];
    costs[pool] = {
      ...costs[pool],
      [side]: {
        ...measuredOn(
          Math.round(Math.max(...measured.map((cost) => cost.startMs))),
          Math.round(Math.max(...measured.map((cost) => cost.setupMs))),
          Math.round(Math.max(...measured.map((cost) => cost.fixedMs))),
        ),
        ...(measured.some((cost) => cost.pickupMs !== undefined)
          ? { pickupMs: Math.round(Math.max(...measured.map((cost) => cost.pickupMs ?? 0))) }
          : {}),
      },
    };
  }
  return costs as MachineCosts;
};

export const jobStartedVariable = "GATE_JOB_STARTED_AT";

const wholeMs = (value: string | undefined) =>
  value !== undefined && /^\d+$/u.test(value) ? Number(value) : undefined;

export const machineTimesOf = (
  env: { readonly [name: string]: string | undefined },
  nowMs: number,
) => {
  const startedAt = wholeMs(env[jobStartedVariable]);
  return startedAt === undefined || startedAt > nowMs ? {} : { setupMs: nowMs - startedAt };
};

export const imageWaitOf = (recorded: string | undefined, startedSelfHost: boolean) => {
  const imageWaitMs = wholeMs(recorded?.trim());
  if (imageWaitMs !== undefined) return { imageWaitMs };
  if (!startedSelfHost) return {};
  return {
    imageWaitMissing:
      recorded === undefined
        ? "this machine ran self-host journeys, but their setup recorded no wait for the self-host image"
        : `the self-host image wait was recorded as ${JSON.stringify(recorded.trim().slice(0, 40))}, not whole milliseconds`,
  };
};
