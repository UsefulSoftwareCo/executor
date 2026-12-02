import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  watch,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Schema } from "effect";
import { journeys as declaredJourneys } from "../../journeys/src/journeys/index.ts";
import {
  journeySelfHostImageVariable,
  selfHostImageTag,
} from "../../journeys/src/implementation/hosted-setup.ts";
import { buildSelfHostImage, cloudTemplateName, createCloudTemplate } from "../../lab/src/index.ts";
import { memoryShareVariable } from "../../lab/src/implementation/memory-plan.ts";
import { starvedCommand, starvedSliceName, stopStarved } from "../../scripts/starvation.ts";
import {
  productStartFileVariable,
  type ProductStart,
} from "../../lab/src/contracts/product-start.ts";
import {
  WorkerDeathsJson,
  workerDeathsDuring,
  workerDeathsFile,
} from "../../lab/src/contracts/worker-death.ts";
import { withWorkerDeaths, type JourneyTime } from "../src/implementation/gate/machine-results.ts";
import {
  admissionFailureLines,
  admissionRunFailures,
  admissionRunSeed,
  journeyRunEndOf,
  admissionSeedNote,
  starvedTimeScale,
} from "../src/contracts/admission.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    workers: { type: "string" },
    starved: { type: "boolean", default: false },
    runs: { type: "string" },
    parallel: { type: "string" },
    "deadline-seconds": { type: "string" },
    "memory-share-mb": { type: "string" },
    seed: { type: "string" },
    "unit-key": { type: "string" },
    journey: { type: "string" },
    out: { type: "string" },
  },
});
const workers = Number(values.workers);
const runs = Number(values.runs);
const parallel = Number(values.parallel);
const deadlineMs = Number(values["deadline-seconds"]) * 1000;
const memoryShareMb =
  values["memory-share-mb"] === undefined ? undefined : Number(values["memory-share-mb"]);
const availableMb = () => {
  const match = /^MemAvailable:\s+(\d+) kB$/mu.exec(readFileSync("/proc/meminfo", "utf8"));
  return match === null ? undefined : Math.floor(Number(match[1]) / 1024);
};
const memory = { startAvailableMb: availableMb(), lowestAvailableMb: availableMb() };
const sampling = setInterval(() => {
  const now = availableMb();
  if (
    now !== undefined &&
    (memory.lowestAvailableMb === undefined || now < memory.lowestAvailableMb)
  )
    memory.lowestAvailableMb = now;
}, 2_000);
sampling.unref();
const refused: Array<{ readonly run: number; readonly message: string }> = [];
const out = values.out;
if (
  out === undefined ||
  positionals.length === 0 ||
  ![workers, runs, parallel, deadlineMs].every((value) => Number.isInteger(value) && value > 0)
) {
  process.stderr.write(
    "Usage: node ci/scripts/journey-admission.ts --workers N [--starved] --runs N --parallel N --deadline-seconds N [--seed N] [--unit-key KEY] [--journey ID,...] --out DIR FILE...\n",
  );
  process.exit(2);
}
mkdirSync(out, { recursive: true });
const unitKey =
  values["unit-key"] ??
  createHash("sha256")
    .update(JSON.stringify([positionals, values.workers, values.starved, values.journey ?? ""]))
    .digest("hex")
    .slice(0, 16);
const replaySeed = values.seed === undefined ? undefined : Number(values.seed);
process.stdout.write(
  admissionSeedNote({ unitKey, replay: replaySeed, inherited: process.env.LAB_SEED }),
);
const only = (values.journey ?? "").split(",").filter((id) => id !== "");

type JourneyAdmissionRun = {
  readonly run: number;
  readonly code: number;
  readonly seed: number | undefined;
  readonly ms: number;
  readonly failures: ReadonlyArray<string>;
  readonly journeys: ReadonlyArray<{
    readonly journey: string;
    readonly ms: number;
    readonly passed: boolean;
  }>;
};

const journeyTimes = (evidence: string) => {
  const side = join(evidence, "after");
  if (!existsSync(side)) return [];
  return readdirSync(side)
    .toSorted()
    .flatMap((entry) => {
      const result = join(side, entry, "result.json");
      if (!existsSync(result)) return [];
      const { journey, durationMs, status } = JSON.parse(readFileSync(result, "utf8")) as {
        readonly journey: string;
        readonly durationMs: number;
        readonly status: string;
      };
      return [{ journey, ms: durationMs, passed: status === "passed" }];
    });
};

const failedJourneys = (evidence: string) => {
  const side = join(evidence, "after");
  if (!existsSync(side)) return [];
  return readdirSync(side)
    .toSorted()
    .flatMap((entry) => {
      const result = join(side, entry, "result.json");
      if (!existsSync(result)) return [];
      const { journey, status, detail } = JSON.parse(readFileSync(result, "utf8")) as {
        readonly journey: string;
        readonly status: string;
        readonly detail?: string;
      };
      return status === "failed" ? [{ journey, ...(detail === undefined ? {} : { detail }) }] : [];
    });
};

const journeyStarts = (evidence: string): ReadonlyArray<JourneyTime> => {
  const side = join(evidence, "after");
  if (!existsSync(side)) return [];
  return readdirSync(side)
    .toSorted()
    .flatMap((entry) => {
      const result = join(side, entry, "result.json");
      if (!existsSync(result)) return [];
      const { journey, durationMs, startedAtMs } = JSON.parse(readFileSync(result, "utf8")) as {
        readonly journey: string;
        readonly durationMs: number;
        readonly startedAtMs?: number;
      };
      return startedAtMs === undefined ? [] : [{ journey, startedAtMs, durationMs }];
    });
};

const sliceOf = (run: number) => starvedSliceName(`jadm${process.pid}x${run}`);

const command = (run: number, evidence: string) => {
  const journeys = [
    process.execPath,
    "scripts/journeys.ts",
    "--workers",
    String(workers),
    "--evidence",
    evidence,
    ...(values.starved ? ["--time-scale", String(starvedTimeScale)] : []),
    ...(only.length > 0 ? ["--journey", only.join(",")] : []),
    ...positionals,
  ];
  return values.starved
    ? starvedCommand({
        slice: sliceOf(run),
        ...(needs.size > 0 ? { holds: join(out, `run-${run}-holds`) } : {}),
        command: journeys,
      })
    : journeys;
};

const needs = new Set(
  declaredJourneys
    .filter(
      (journey) =>
        positionals.includes(`journeys/test/${journey.id.split(".")[0]}.journey.ts`) &&
        (only.length === 0 || only.includes(journey.id)),
    )
    .flatMap((journey) =>
      journey.instance === "cloud" || journey.instance === "self-host" ? [journey.instance] : [],
    ),
);
let selfHostImage: string | undefined;
if (needs.size > 0) {
  const preparing = performance.now();
  const [image] = await Effect.runPromise(
    Effect.scoped(
      Effect.all(
        [
          needs.has("self-host")
            ? buildSelfHostImage({
                checkout: root,
                logFile: join(out, "self-host-image.log"),
                tag: selfHostImageTag(root),
              }).pipe(Effect.map((built) => built.image))
            : Effect.succeed(undefined),
          needs.has("cloud")
            ? createCloudTemplate({
                checkout: root,
                template: join(root, ".lab", cloudTemplateName),
                logFile: join(out, "cloud-template.log"),
              }).pipe(Effect.as(undefined))
            : Effect.succeed(undefined),
        ],
        { concurrency: 2 },
      ),
    ).pipe(Effect.provide(NodeServices.layer)),
  );
  selfHostImage = image;
  process.stdout.write(
    `journey admission: ${[...needs].join(" and ")} prepared once for every run${image === undefined ? "" : `, which reads self-host image ${image.slice(0, 19)} and never builds it`}, in ${((performance.now() - preparing) / 1000).toFixed(1)} s\n`,
  );
}

const startedAt = performance.now();
const pastDeadline = () => performance.now() - startedAt >= deadlineMs;
const abandoned = new Set<number>();
const cutAt = new Map<number, number>();
const active = new Map<number, ReturnType<typeof spawn>>();
const finished: Array<JourneyAdmissionRun> = [];

const startsOneAtATime = values.starved === true && needs.has("cloud");
let startGate: Promise<void> = Promise.resolve();
const takeStartTurn = () => {
  const before = startGate;
  let release = () => {};
  startGate = new Promise<void>((done) => {
    release = done;
  });
  return before.then(() => release);
};
const starts: Array<{
  readonly run: number;
  readonly waitedMs: number;
  readonly cut: boolean;
  readonly start?: ProductStart;
}> = [];
const readStart = (file: string): ProductStart | undefined => {
  if (!existsSync(file)) return undefined;
  const text = readFileSync(file, "utf8").trim();
  return text === "" ? undefined : (JSON.parse(text) as ProductStart);
};

const turnFor = (run: number) => {
  const queued = performance.now();
  return (startsOneAtATime ? takeStartTurn() : Promise.resolve(() => {})).then((release) => ({
    release,
    waitedMs: Math.round(performance.now() - queued),
    run,
  }));
};

const runOne = (run: number) =>
  turnFor(run).then(
    ({ release, waitedMs }) =>
      new Promise<JourneyAdmissionRun | undefined>((resolve) => {
        if (pastDeadline()) {
          release();
          resolve(undefined);
          return;
        }
        const startFile = join(out, `run-${run}-start.json`);
        const startName = `run-${run}-start.json`;
        const watcher = watch(out, (_, name) => {
          if (name === startName && existsSync(startFile)) release();
        });
        const evidence = join(out, `run-${run}`);
        const log = join(out, `run-${run}.log`);
        mkdirSync(evidence, { recursive: true });
        const [program, ...args] = command(run, evidence);
        const begin = performance.now();
        const output: Array<Buffer> = [];
        const child = spawn(program!, args, {
          cwd: root,
          stdio: ["ignore", "pipe", "pipe"],
          detached: !values.starved,
          env: {
            ...process.env,
            LAB_SEED: String(replaySeed ?? admissionRunSeed(unitKey, run)),
            [productStartFileVariable]: startFile,
            ...(memoryShareMb === undefined
              ? {}
              : { [memoryShareVariable]: String(memoryShareMb) }),
            ...(selfHostImage === undefined
              ? {}
              : { [journeySelfHostImageVariable]: selfHostImage }),
          },
        });
        active.set(run, child);
        child.stdout.on("data", (chunk: Buffer) => output.push(chunk));
        child.stderr.on("data", (chunk: Buffer) => output.push(chunk));
        child.on("close", (code) => {
          active.delete(run);
          watcher.close();
          release();
          const start = readStart(startFile);
          starts.push({
            run,
            waitedMs,
            cut: abandoned.has(run),
            ...(start === undefined ? {} : { start }),
          });
          const text = Buffer.concat(output).toString("utf8");
          const deathsPath = join(evidence, "after", "hosted", workerDeathsFile);
          const died = existsSync(deathsPath)
            ? withWorkerDeaths(
                [],
                journeyStarts(evidence),
                workerDeathsDuring(
                  Schema.decodeUnknownSync(WorkerDeathsJson)(readFileSync(deathsPath, "utf8")),
                  cutAt.get(run),
                ),
              ).died.map((death) => death.cause)
            : [];
          if (abandoned.has(run) && died.length === 0) {
            const after = ((performance.now() - begin) / 1000).toFixed(1);
            writeFileSync(
              join(out, `run-${run}.cut.log`),
              `CUT: the unit stopped this run at its ${deadlineMs / 1000} s deadline, ${after} s after it started. The run is discarded, neither a pass nor a failure. Lines marked [cut] below are the stop tearing the run down (a closed browser, a closed connection), not results of the journeys.\n\n${text
                .split("\n")
                .map((line) => (/ FAIL |×|Error|closed/u.test(line) ? `[cut] ${line}` : line))
                .join("\n")}`,
            );
            rmSync(evidence, { recursive: true, force: true });
            process.stdout.write(
              `admission run ${run} was cut at the ${deadlineMs / 1000} s deadline, ${after} s after it started; it is discarded, neither a pass nor a failure (log: run-${run}.cut.log)\n`,
            );
            resolve(undefined);
            return;
          }
          writeFileSync(log, text);
          const exit = code ?? 1;
          if (journeyRunEndOf(exit).kind === "refused for memory") {
            const message =
              text
                .split("\n")
                .find((line) => line.includes("need about"))
                ?.trim() ?? `exit ${exit}`;
            refused.push({ run, message });
            process.stdout.write(
              `admission run ${run} was refused by the memory check before it started: the unit was planned wrongly, and no journey failed (${message})\n`,
            );
            rmSync(evidence, { recursive: true, force: true });
            resolve(undefined);
            return;
          }
          const seed = /journeys: seed (\d+)/u.exec(text)?.[1];
          const failures =
            exit === 0 && died.length === 0
              ? []
              : admissionFailureLines({ journeys: failedJourneys(evidence), output: text });
          const outcome: JourneyAdmissionRun = {
            run,
            code: exit,
            seed: seed === undefined ? undefined : Number(seed),
            ms: Math.round(performance.now() - begin),
            failures: admissionRunFailures({ exitCode: exit, lines: failures, died }),
            journeys: journeyTimes(evidence),
          };
          process.stdout.write(
            `admission run ${run} ${outcome.failures.length === 0 ? "pass" : "FAIL"} in ${(outcome.ms / 1000).toFixed(1)} s seed ${outcome.seed ?? "?"} workers=${workers}${values.starved ? " cpu-starved" : ""}\n`,
          );
          if (outcome.failures.length === 0) rmSync(evidence, { recursive: true, force: true });
          resolve(outcome);
        });
      }),
  );

const deadline = setTimeout(() => {
  for (const [run, child] of active) {
    abandoned.add(run);
    cutAt.set(run, Date.now());
    if (values.starved) stopStarved(sliceOf(run));
    else if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
  }
}, deadlineMs);
const queue = Array.from({ length: runs }, (_, index) => index);
const worker = async () => {
  while (queue.length > 0 && !pastDeadline()) {
    const outcome = await runOne(queue.shift()!);
    if (outcome !== undefined) finished.push(outcome);
  }
};
await Promise.all(Array.from({ length: parallel }, worker));
clearTimeout(deadline);
writeFileSync(join(out, "runs.json"), `${JSON.stringify(finished, null, 2)}\n`);
writeFileSync(join(out, "starts.json"), `${JSON.stringify(starts, null, 2)}\n`);
clearInterval(sampling);
const lastAvailable = availableMb();
if (
  lastAvailable !== undefined &&
  (memory.lowestAvailableMb === undefined || lastAvailable < memory.lowestAvailableMb)
)
  memory.lowestAvailableMb = lastAvailable;
writeFileSync(
  join(out, "memory.json"),
  `${JSON.stringify({ ...memory, shareMb: memoryShareMb, refused }, null, 2)}\n`,
);
process.stdout.write(
  `journey admission: the machine had ${memory.startAvailableMb ?? "?"} MB available at the start and at least ${memory.lowestAvailableMb ?? "?"} MB throughout${memoryShareMb === undefined ? "" : `, with each run given ${memoryShareMb} MB`}${refused.length > 0 ? `; ${refused.length} run${refused.length === 1 ? " was" : "s were"} refused for memory` : ""}\n`,
);
for (const entry of starts)
  if (entry.start !== undefined)
    process.stdout.write(
      `admission run ${entry.run}: products ready ${((entry.start.readyAt - entry.start.startedAt) / 1000).toFixed(1)} s after the run began${entry.waitedMs > 0 ? `, after waiting ${(entry.waitedMs / 1000).toFixed(1)} s for the previous run's start` : ""}${entry.start.cloud === undefined ? "" : ` (Cloud: template ${entry.start.cloud.templateMs} ms, stand-ins ${entry.start.cloud.standInsMs} ms, Postgres ${entry.start.cloud.postgresMs} ms, prepare ${entry.start.cloud.prepareMs} ms, plan ${entry.start.cloud.planMs} ms, ready ${entry.start.cloud.readyMs} ms)`}${entry.cut ? "; this run was cut" : ""}\n`,
    );
process.stdout.write(
  `journey admission: ${finished.filter((run) => run.failures.length === 0).length}/${finished.length} clean runs of ${runs} planned; each run in ${join(out, "runs.json")}\n`,
);
