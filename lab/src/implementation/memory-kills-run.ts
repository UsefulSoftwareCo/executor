import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { markMemoryKills, memoryKillsSince } from "./memory-kills.ts";

const mark = markMemoryKills();
const machine = markMemoryKills("/proc", "/no-cgroups-here");

const say = (signal?: string | null) =>
  process.stdout.write(
    `${JSON.stringify({ signal, own: memoryKillsSince(mark), machine: memoryKillsSince(machine) })}\n`,
  );

const roles: Readonly<Record<string, () => void>> = {
  watches: () => {
    say();
    setInterval(say, 100);
  },
  "loses-a-child": () => {
    spawn(process.execPath, [import.meta.filename, "is-killed"], { stdio: "ignore" }).on(
      "exit",
      (_code, signal) => say(signal),
    );
    setInterval(() => {}, 60_000);
  },
  "is-killed": () => {
    if (!/^\d+$/mu.test(readFileSync("/sys/fs/cgroup/memory.max", "utf8")))
      throw new Error("this container has no memory limit, so nothing here may use memory up");
    say();
    const held: Array<Buffer> = [];
    while (held.length < 256) held.push(Buffer.alloc(4 << 20, 1));
  },
};

roles[process.argv[2] ?? ""]?.();
