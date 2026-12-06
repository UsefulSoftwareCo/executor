import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, readdirSync, watch, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  starvationHoldsVariable,
  starvationSliceVariable,
} from "../lab/src/contracts/starvation.ts";
import { timeScaleVariable } from "../lab/src/contracts/time-scale.ts";
import { setStarvedQuota } from "./starvation.ts";

const separator = process.argv.indexOf("--");
const { values } = parseArgs({
  args: process.argv.slice(2, separator < 0 ? undefined : separator),
  options: {
    slice: { type: "string" },
    cpus: { type: "string" },
    spinners: { type: "string" },
    holds: { type: "string" },
    "time-scale": { type: "string", default: "1" },
  },
});
const [command, ...args] = separator < 0 ? [] : process.argv.slice(separator + 1);
const cpus = Number(values.cpus);
const spinnerCount = Number(values.spinners);
const { slice, holds } = values;
if (
  command === undefined ||
  slice === undefined ||
  !Number.isInteger(cpus) ||
  !Number.isInteger(spinnerCount)
) {
  process.stderr.write(
    "Usage: node scripts/starve.ts --slice NAME.slice --cpus N --spinners N [--time-scale N] [--holds DIR] -- COMMAND...\n" +
      "Runs COMMAND in its slice with N CPUs and N busy loops: for the whole run, or with --holds only while a test holds the starvation.\n" +
      "Start it through scripts/starvation.ts (starvedCommand), which puts it in the slice.\n",
  );
  process.exit(2);
}

const spinners: Array<ChildProcess> = Array.from({ length: spinnerCount }, () => {
  const spinner = spawn(process.execPath, ["-e", "for(;;){}"], { stdio: "ignore" });
  spinner.kill("SIGSTOP");
  return spinner;
});
const signalSpinners = (signal: NodeJS.Signals) => {
  for (const spinner of spinners) spinner.kill(signal);
};

let starved = false;
const starveNow = (on: boolean) => {
  if (on === starved) return;
  if (on) {
    setStarvedQuota(slice, `${cpus * 100}%`);
    signalSpinners("SIGCONT");
  } else {
    signalSpinners("SIGSTOP");
    setStarvedQuota(slice, "");
  }
  starved = on;
};

const watcher =
  holds === undefined
    ? undefined
    : (() => {
        mkdirSync(holds, { recursive: true });
        const settle = () => {
          const entries = readdirSync(holds);
          const wants = entries.filter((entry) => entry.endsWith(".want"));
          starveNow(wants.length > 0);
          if (starved)
            for (const want of wants) {
              const held = want.replace(/\.want$/u, ".held");
              if (!entries.includes(held)) writeFileSync(join(holds, held), "");
            }
        };
        return watch(holds, settle);
      })();
if (holds === undefined) starveNow(true);
process.stderr.write(
  `starve: ${slice} runs with ${cpus} CPUs and ${spinnerCount} busy loops ${holds === undefined ? "for the whole run" : "while a test holds it"}\n`,
);

const child = spawn(command, args, {
  stdio: "inherit",
  env: {
    ...process.env,
    [starvationSliceVariable]: slice,
    [timeScaleVariable]: values["time-scale"],
    ...(holds === undefined ? {} : { [starvationHoldsVariable]: holds }),
  },
});
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => child.kill(signal));
child.on("exit", (code, signal) => {
  watcher?.close();
  signalSpinners("SIGKILL");
  if (starved) setStarvedQuota(slice, "");
  process.exit(code ?? (signal === null ? 1 : 128));
});
