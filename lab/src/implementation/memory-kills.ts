import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import type { MemoryKills } from "../contracts/journey.ts";

export const memoryKillCount = (): number => {
  try {
    const line = readFileSync("/proc/vmstat", "utf8")
      .split("\n")
      .find((entry) => entry.startsWith("oom_kill "));
    return line === undefined ? 0 : Number(line.split(" ")[1]);
  } catch {
    return 0;
  }
};

const kernelKills = (): ReadonlyArray<string> => {
  for (const [command, args] of [
    ["dmesg", []],
    ["sudo", ["-n", "dmesg"]],
  ] as const) {
    const read = spawnSync(command, args, { encoding: "utf8", timeout: 5000 });
    if (read.status === 0)
      return read.stdout.split("\n").filter((line) => /Out of memory: Killed process/u.test(line));
  }
  return [];
};

export const memoryKillsSince = (before: number): MemoryKills => {
  const count = memoryKillCount() - before;
  return { count, lines: count <= 0 ? [] : kernelKills().slice(-count) };
};
