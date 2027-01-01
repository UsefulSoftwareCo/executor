import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { MemoryKills } from "../contracts/journey.ts";

export interface MemoryKillMark {
  readonly file: string;
  readonly cgroup: string | undefined;
  readonly kills: number | undefined;
  readonly containers: number;
}

interface KilledContainer {
  readonly id: string | undefined;
  readonly what: string;
  readonly flagged: boolean;
}
const killedContainers: Array<KilledContainer> = [];

const text = (file: string) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
};

const killsIn = (file: string) => {
  const count = /^oom_kill (\d+)$/mu.exec(text(file))?.[1];
  return count === undefined ? undefined : Number(count);
};

// external: memory.events counts a cgroup and everything below it, memory.events.local only the cgroup itself; oom_kill counts every process killed, also those of a group kill. The root cgroup, cgroup v1 and a namespace without /sys/fs/cgroup have no such file, so there only the whole machine's count is left.
export const markMemoryKills = (proc = "/proc", cgroups = "/sys/fs/cgroup"): MemoryKillMark => {
  const containers = killedContainers.length;
  const cgroup = /^0::(.+)$/mu.exec(text(join(proc, "self/cgroup")))?.[1];
  if (cgroup !== undefined) {
    const file = join(cgroups, cgroup, "memory.events");
    const kills = killsIn(file);
    if (kills !== undefined) return { file, cgroup, kills, containers };
  }
  const file = join(proc, "vmstat");
  const kills = killsIn(file);
  if (kills === undefined && process.platform === "linux")
    throw new Error(
      `Neither this run's cgroup nor ${file} counts memory kills, so none could be seen.`,
    );
  return { file, cgroup: undefined, kills, containers };
};

export const killedExitCode = 137;

export interface ContainerState {
  readonly ExitCode: number;
  readonly OOMKilled: boolean;
}

export interface OwnStop {
  readonly reachedLimit: boolean;
  readonly dockerSentSigkill: boolean;
}

// external: Docker sets OOMKilled from oom_kill in the container's own memory.events and keeps it after the container ended, but can miss a kill that ends the container at once; SIGKILL, exit code 137, is then all that is left of it. Docker sends one itself when a stop reaches its time limit, and records it, but it records one that somebody else asked for just the same.
export const containerLoss = (
  ended: ContainerState,
  stop: OwnStop,
): "flagged" | "suspected" | undefined => {
  if (ended.OOMKilled) return "flagged";
  const explained = stop.reachedLimit && stop.dockerSentSigkill;
  return ended.ExitCode === killedExitCode && !explained ? "suspected" : undefined;
};

export const noteKilledContainer = (container: KilledContainer) => {
  killedContainers.push(container);
};

const kernelKills = (ours: (line: string) => boolean): ReadonlyArray<string> => {
  for (const [command, args] of [
    ["dmesg", []],
    ["sudo", ["-n", "dmesg"]],
  ] as const) {
    const read = spawnSync(command, args, { encoding: "utf8", timeout: 5000 });
    if (read.status === 0)
      return read.stdout
        .split("\n")
        .filter((line) => /oom-kill:.*task_memcg=/u.test(line) && ours(line));
  }
  return [];
};

export const memoryKillsSince = (mark: MemoryKillMark): MemoryKills => {
  const now = killsIn(mark.file);
  if (mark.kills !== undefined && now === undefined)
    throw new Error(`${mark.file} counted this run's memory kills and can no longer be read.`);
  const counted = mark.kills === undefined || now === undefined ? 0 : now - mark.kills;
  const containers = killedContainers.slice(mark.containers);
  const { cgroup } = mark;
  const flagged = containers.filter((container) => container.flagged).length;
  const confirmed = cgroup === undefined ? Math.max(counted, flagged) : counted + flagged;
  const count =
    cgroup === undefined ? Math.max(confirmed, containers.length) : counted + containers.length;
  const suspected = count - confirmed;
  if (count === 0) return { count, suspected, places: [], lines: [] };
  const ours = (line: string) =>
    cgroup === undefined ||
    containers.some(({ id }) => id !== undefined && line.includes(id)) ||
    (counted > 0 &&
      cgroup !== "/" &&
      [",", "/"].some((end) => line.includes(`task_memcg=${cgroup}${end}`)));
  return {
    count,
    suspected,
    places: [
      ...(counted === 0
        ? []
        : [
            cgroup === undefined
              ? `${counted} anywhere on this machine, counted in ${mark.file} because this run has no cgroup of its own to read`
              : `${counted} in the run's own cgroup ${cgroup}, which holds every journey of the run`,
          ]),
      ...containers.map(({ what, flagged }) =>
        flagged
          ? `in the container ${what}, which this journey started`
          : `the container ${what}, which this journey started, ended by a SIGKILL that the run's own stop does not explain; a memory kill Docker missed leaves only that`,
      ),
    ],
    lines: kernelKills(ours).slice(-count),
  };
};
