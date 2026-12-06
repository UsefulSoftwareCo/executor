import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  admissionMatrix,
  admissionRunSeed,
  admissionSeedNote,
  describeCell,
  unitDeadlineMs,
} from "../ci/src/contracts/admission.ts";
import { starvedCommand, starvedSliceName, stopStarved } from "./starvation.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const argv = process.argv.slice(2);
const option = (name: string, fallback: number) => {
  const index = argv.indexOf(name);
  if (index === -1) return fallback;
  const value = Number(argv[index + 1]);
  if (!Number.isInteger(value) || value < 1) {
    process.stderr.write(`${name} needs a positive integer.\n`);
    process.exit(2);
  }
  argv.splice(index, 2);
  return value;
};
const runs = option("--runs", 300);
const cellOption = (() => {
  const index = argv.indexOf("--cell");
  if (index === -1) return undefined;
  const value = Number(argv[index + 1]);
  if (!Number.isInteger(value) || value < 0) {
    process.stderr.write("--cell needs a cell number, 0 or more.\n");
    process.exit(2);
  }
  argv.splice(index, 2);
  return value;
})();
const configOption = (() => {
  const index = argv.indexOf("--config");
  if (index === -1) return undefined;
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) {
    process.stderr.write("--config needs a vitest configuration file.\n");
    process.exit(2);
  }
  argv.splice(index, 2);
  return value;
})();
const parallel = option("--parallel", 1);
const seedOption = (() => {
  const index = argv.indexOf("--seed");
  if (index === -1) return undefined;
  const value = Number(argv[index + 1]);
  if (!Number.isInteger(value) || value < 0) {
    process.stderr.write("--seed needs a seed, 0 or more.\n");
    process.exit(2);
  }
  argv.splice(index, 2);
  return value;
})();
const unitKey = (() => {
  const index = argv.indexOf("--unit-key");
  if (index === -1)
    return createHash("sha256").update(JSON.stringify(argv)).digest("hex").slice(0, 16);
  const value = argv[index + 1] ?? "";
  argv.splice(index, 2);
  return value;
})();
process.stdout.write(
  admissionSeedNote({ unitKey, replay: seedOption, inherited: process.env.LAB_SEED }),
);
const budgetSeconds = argv.includes("--deadline-seconds")
  ? option("--deadline-seconds", 1)
  : undefined;
const endsAt = argv.includes("--ends-at") ? option("--ends-at", 1) : undefined;
const unitDeadline = unitDeadlineMs({
  budgetMs: budgetSeconds === undefined ? undefined : budgetSeconds * 1000,
  endsAtMs: endsAt,
  nowMs: Date.now(),
});
const deadlineSeconds =
  unitDeadline.deadlineMs === undefined ? undefined : Math.floor(unitDeadline.deadlineMs / 1000);
if (unitDeadline.byClock)
  process.stdout.write(
    `admission: the verdict's clock ends this unit in ${deadlineSeconds} s, before its ${budgetSeconds ?? "unbounded"} s budget; runs still going then are discarded and run in a later unit\n`,
  );
const files = argv;
if (files.length === 0) {
  process.stderr.write(
    "Usage: bun run test:admission [--runs 300] [--parallel N] [--cell N] [--config vitest.hosted.config.ts] <test files...>\nRuns the files across the perturbation matrix and fails on the first flaky result.\n",
  );
  process.exit(2);
}

const cpus = availableParallelism();
const cells = admissionMatrix(cpus);
type Cell = (typeof cells)[number];
const only = cellOption === undefined ? undefined : cells[cellOption];
if (cellOption !== undefined && only === undefined) {
  process.stderr.write(`--cell must be 0 to ${cells.length - 1}.\n`);
  process.exit(2);
}
const cellOf = (run: number) => only ?? cells[run % cells.length]!;

const directory = join(root, ".lab", "admission", new Date().toISOString().replaceAll(":", "-"));
mkdirSync(directory, { recursive: true });

const hosted = configOption?.includes("hosted") === true;
const sliceOf = (run: number) => starvedSliceName(`adm${process.pid}x${run}`);
const command = (cell: Cell, run: number) => {
  const vitest = [
    process.execPath,
    join(root, "scripts", "test.ts"),
    ...(configOption === undefined ? [] : ["--config", configOption]),
    `--maxWorkers=${cell.workers}`,
    "--reporter=dot",
    "--reporter=./lab/src/vitest/reporter.ts",
    ...files,
  ];
  if (cell.load === "idle") return vitest;
  return starvedCommand({
    slice: sliceOf(run),
    ...(hosted ? { holds: join(directory, `run-${run}-holds`) } : {}),
    command: vitest,
  });
};

const active = new Map<number, ReturnType<typeof spawn>>();
const abandoned = new Set<number>();

interface Outcome {
  readonly run: number;
  readonly seed: number;
  readonly cell: Cell;
  readonly code: number;
  readonly seconds: number;
  readonly failures: ReadonlyArray<string>;
}

const runOne = (run: number) =>
  new Promise<Outcome>((resolve) => {
    const cell = cellOf(run);
    const seed = seedOption ?? admissionRunSeed(unitKey, run);
    const results = join(directory, `run-${run}`);
    const [program, ...args] = command(cell, run);
    const started = performance.now();
    startedOf.set(run, started);
    const child = spawn(program!, args, {
      cwd: root,
      env: {
        ...process.env,
        LAB_SEED: String(seed),
        LAB_TZ: cell.tz,
        LAB_LANG: cell.lang,
        LAB_RESULTS_DIR: results,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    active.set(run, child);
    const output: Array<Buffer> = [];
    child.stdout.on("data", (chunk: Buffer) => output.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => output.push(chunk));
    child.on("close", (code) => {
      active.delete(run);
      writeFileSync(`${results}.log`, Buffer.concat(output));
      const failures = (() => {
        try {
          const summary = JSON.parse(readFileSync(join(results, "run.json"), "utf8")) as {
            readonly tests: ReadonlyArray<{
              readonly file: string;
              readonly name: string;
              readonly state: string;
            }>;
            readonly breaches: ReadonlyArray<string>;
            readonly unhandledErrors: ReadonlyArray<string>;
          };
          return [
            ...summary.tests
              .filter((test) => test.state !== "passed")
              .map((test) => `${test.file} › ${test.name}: ${test.state}`),
            ...summary.breaches,
            ...summary.unhandledErrors,
          ];
        } catch {
          return ["the run wrote no result file"];
        }
      })();
      resolve({
        run,
        seed,
        cell,
        code: code ?? 1,
        seconds: Math.round((performance.now() - started) / 100) / 10,
        failures: code === 0 ? failures : failures.length > 0 ? failures : [`exit code ${code}`],
      });
    });
  });

const stopScopes = (signal: NodeJS.Signals) => {
  for (const run of active.keys())
    if (cellOf(run).load === "cpu-starved") stopStarved(sliceOf(run));
  process.kill(process.pid, signal);
};
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => stopScopes(signal));

const outcomes: Array<Outcome> = [];
const startedOf = new Map<number, number>();
const runningFor = new Map<number, number>();
const queue = Array.from({ length: runs }, (_, index) => index);
const startedAt = performance.now();
const pastDeadline = () =>
  deadlineSeconds !== undefined && performance.now() - startedAt >= deadlineSeconds * 1000;
const deadline =
  deadlineSeconds === undefined
    ? undefined
    : setTimeout(() => {
        for (const [run, child] of active) {
          abandoned.add(run);
          runningFor.set(run, Math.round(performance.now() - (startedOf.get(run) ?? startedAt)));
          if (cellOf(run).load === "cpu-starved") stopStarved(sliceOf(run));
          else child.kill("SIGKILL");
        }
      }, deadlineSeconds * 1000);
deadline?.unref();
const worker = async () => {
  while (queue.length > 0 && !pastDeadline()) {
    const run = queue.shift()!;
    const outcome = await runOne(run);
    if (abandoned.has(run)) {
      process.stdout.write(
        `admission run ${run} was still running at the ${deadlineSeconds} s deadline, ${((runningFor.get(run) ?? 0) / 1000).toFixed(1)} s after it started; it is discarded, neither a pass nor a failure\n`,
      );
      continue;
    }
    outcomes.push(outcome);
    const status = outcome.failures.length === 0 ? "pass" : "FAIL";
    process.stdout.write(
      `admission ${outcomes.length}/${runs} run ${run} ${status} in ${outcome.seconds}s seed ${outcome.seed} ${describeCell(outcome.cell)}\n`,
    );
    for (const failure of outcome.failures)
      process.stdout.write(
        `  ${failure}\n  replay: LAB_SEED=${outcome.seed} LAB_TZ=${outcome.cell.tz} LAB_LANG=${outcome.cell.lang}\n`,
      );
  }
};
await Promise.all(Array.from({ length: parallel }, worker));
if (deadline !== undefined) clearTimeout(deadline);
const done = outcomes.length;

const failed = outcomes.filter((outcome) => outcome.failures.length > 0);
const byCell = (only === undefined ? cells : [only]).map((cell) => {
  const mine = outcomes.filter((outcome) => outcome.cell === cell);
  const seconds = mine.map((outcome) => outcome.seconds).sort((left, right) => left - right);
  return {
    cell: describeCell(cell),
    runs: mine.length,
    failed: mine.filter((outcome) => outcome.failures.length > 0).length,
    medianSeconds: seconds[Math.floor(seconds.length / 2)] ?? 0,
    maxSeconds: seconds.at(-1) ?? 0,
  };
});
const summary = { files, runs, done, failed: failed.length, cells: byCell, failures: failed };
writeFileSync(join(directory, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
process.stdout.write(
  `admission: ${done - failed.length}/${done} clean runs${done < runs ? ` (stopped at the ${deadlineSeconds} s deadline after ${done} of ${runs} runs; the rest run in a later unit)` : ""} across ${only === undefined ? `${cells.length} matrix cells` : `matrix cell ${cellOption} (${describeCell(only)})`}. Summary: ${join(directory, "summary.json")}\n`,
);
process.exit(failed.length === 0 && done > 0 ? 0 : failed.length === 0 ? 3 : 1);
