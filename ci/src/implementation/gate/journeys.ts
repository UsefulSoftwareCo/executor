import { availableParallelism } from "node:os";
import { imageWaitOf, machineTimesOf } from "./machine-costs.ts";
import { imageWaitFileVariable } from "../../../../lab/src/contracts/images.ts";
import { productStartMs, type ProductStart } from "../../../../lab/src/contracts/product-start.ts";
import {
  parseLabRun,
  productFailureOf,
  startLogPathOf,
  withTestResults,
  withWorkerDeaths,
  type JourneyTime,
} from "./machine-results.ts";
import { WorkerDeathsJson, workerDeathsFile } from "../../../../lab/src/contracts/worker-death.ts";
import { Clock, Console, Effect, FileSystem, Option, Path, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { JourneyResult } from "../../../../lab/src/contracts/journey.ts";
import { journeys as declaredJourneys } from "../../../../journeys/src/journeys/index.ts";
import {
  StepId,
  type GatePlan,
  type JourneyOutcome,
  type JourneySide,
  type JourneySideRun,
  type StepResult,
} from "../../contracts/gate.ts";
import { type AdmissionCell } from "../../contracts/admission.ts";
import { journeyWorkersPerShard } from "../../contracts/gate-paths.ts";
import {
  insideNamespace,
  namespaceName,
  networkProblem,
  readNetwork,
  watchedInsideNamespace,
} from "./namespace.ts";

const JourneyResultJson = Schema.fromJsonString(JourneyResult);

export const sideTitle = (side: JourneySide) => (side === "after" ? "head" : "base");

export const journeyStepId = (side: JourneySide, shard: number) =>
  Schema.decodeSync(StepId)(`journeys-${side}-${shard}`);

export const runLogged = (
  root: string,
  command: string,
  args: ReadonlyArray<string>,
  log: string,
  env: { readonly [name: string]: string } = {},
) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const child = yield* spawner.spawn(
      ChildProcess.make(
        "sh",
        ["-c", 'exec >>"$GATE_LOG" 2>&1; exec "$@"', "gate", command, ...args],
        {
          cwd: root,
          env: { FORCE_COLOR: "0", ...env, GATE_LOG: log },
          extendEnv: true,
          stdin: "ignore",
        },
      ),
    );
    return Number(yield* child.exitCode);
  }).pipe(
    Effect.scoped,
    Effect.catch((error) =>
      Console.log(`gate: could not start ${command}: ${String(error)}`).pipe(Effect.as(-1)),
    ),
  );

const timed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const begin = yield* Clock.currentTimeMillis;
    const value = yield* effect;
    return { value, ms: (yield* Clock.currentTimeMillis) - begin };
  });

const tail = (text: string, lines = 60) => text.trimEnd().split("\n").slice(-lines).join("\n");

const seedOf = (text: string) => {
  const match = /journeys: seed (\d+)/u.exec(text);
  return match === null ? undefined : Number(match[1]);
};

export type AdmissionRun = {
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

const AdmissionRunsJson = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      run: Schema.Int,
      code: Schema.Int,
      seed: Schema.optionalKey(Schema.Int),
      ms: Schema.Number,
      failures: Schema.Array(Schema.String),
      journeys: Schema.Array(
        Schema.Struct({ journey: Schema.String, ms: Schema.Number, passed: Schema.Boolean }),
      ),
    }),
  ),
);

export const runJourneyAdmissionCell = (input: {
  readonly root: string;
  readonly files: ReadonlyArray<string>;
  readonly cell: AdmissionCell;
  readonly runs: number;
  readonly parallel: number;
  readonly out: string;
  readonly deadlineMs: number;
  readonly memoryShareMb?: number;
  readonly unitKey: string;
  readonly seed?: number;
  readonly journeys?: ReadonlyArray<string>;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(input.out, { recursive: true });
    const watched = watchedInsideNamespace({
      suite: `journey admission of ${input.files.join(", ")}`,
      results: input.out,
      containers: false,
      command: process.execPath,
      args: [
        "ci/scripts/journey-admission.ts",
        "--workers",
        String(input.cell.workers),
        ...(input.cell.load === "cpu-starved" ? ["--starved"] : []),
        "--runs",
        String(input.runs),
        "--parallel",
        String(input.parallel),
        "--deadline-seconds",
        String(Math.round(input.deadlineMs / 1000)),
        ...(input.memoryShareMb === undefined
          ? []
          : ["--memory-share-mb", String(input.memoryShareMb)]),
        "--unit-key",
        input.unitKey,
        ...(input.seed === undefined ? [] : ["--seed", String(input.seed)]),
        ...(input.journeys === undefined ? [] : ["--journey", input.journeys.join(",")]),
        "--out",
        input.out,
        ...input.files,
      ],
    });
    yield* runLogged(
      input.root,
      watched.command,
      watched.args,
      path.join(input.out, "admission-runs.log"),
    );
    const file = path.join(input.out, "runs.json");
    const runs = (yield* fs.exists(file))
      ? Option.getOrElse(
          Schema.decodeUnknownOption(AdmissionRunsJson)(yield* fs.readFileString(file)),
          () => [],
        )
      : [];
    const network = yield* readNetwork(input.out);
    const memoryFile = path.join(input.out, "memory.json");
    const memory = (yield* fs.exists(memoryFile))
      ? (JSON.parse(yield* fs.readFileString(memoryFile)) as {
          readonly startAvailableMb?: number;
          readonly lowestAvailableMb?: number;
          readonly refused: ReadonlyArray<{ readonly run: number; readonly message: string }>;
        })
      : undefined;
    const startsFile = path.join(input.out, "starts.json");
    const starts = (yield* fs.exists(startsFile))
      ? (
          JSON.parse(yield* fs.readFileString(startsFile)) as ReadonlyArray<{
            readonly waitedMs: number;
            readonly cut: boolean;
            readonly start?: ProductStart;
          }>
        ).flatMap((entry) =>
          entry.start === undefined
            ? []
            : [
                {
                  totalMs: productStartMs(entry.start),
                  waitedMs: entry.waitedMs,
                  cut: entry.cut,
                  phases: Object.fromEntries(
                    (["cloud", "self-host"] as const).flatMap((product) =>
                      Object.entries(entry.start![product] ?? {}).map(([phase, ms]) => [
                        `${product}.${phase}`,
                        ms,
                      ]),
                    ),
                  ),
                },
              ],
        )
      : [];
    return {
      memory,
      starts,
      runs: runs.map((run): AdmissionRun => ({ ...run, seed: run.seed })),
      offNetwork: networkProblem(network, `journey admission of ${input.files.join(", ")}`),
    };
  });

export const runJourneySide = (input: {
  readonly root: string;
  readonly plan: GatePlan;
  readonly side: JourneySide;
  readonly shard: number;
  readonly out: string;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const machine = machineTimesOf(process.env, yield* Clock.currentTimeMillis);
    const imageWaitFile = path.join(input.out, "image-wait-ms");
    yield* fs.remove(imageWaitFile, { force: true });
    const shard = input.plan.journeys.shards.find((candidate) => candidate.index === input.shard);
    const files = shard?.files ?? [];
    const only = shard?.journeys ?? [];
    const logs = path.join(input.out, "logs");
    yield* fs.makeDirectory(logs, { recursive: true });
    const evidence = path.join(input.out, "evidence");
    yield* fs.makeDirectory(evidence, { recursive: true });
    const buildLog = path.join(logs, `journeys-${input.side}-build.log`);
    const runLog = path.join(logs, `journeys-${input.side}-run.log`);
    const commit = input.side === "after" ? input.plan.commits.head : input.plan.commits.base;
    const product =
      input.side === "after"
        ? input.root
        : path.join(path.dirname(input.out), "journeys-base-build", "checkout");
    const overlays = input.side === "before" ? input.plan.journeys.overlays : [];
    yield* Console.log(
      `gate: journeys on ${sideTitle(input.side)} ${commit.slice(0, 10)}, machine ${input.shard}: ${files.join(", ")}`,
    );
    const build = yield* timed(
      input.side === "after"
        ? runLogged(input.root, "bun", ["run", "journeys:build"], buildLog)
        : runLogged(
            input.root,
            "node",
            [
              "journeys/scripts/base.ts",
              "--base",
              commit,
              "--out",
              path.join(path.dirname(input.out), "journeys-base-build"),
              ...overlays.flatMap((overlay) => ["--overlay", overlay]),
            ],
            buildLog,
          ),
    );
    const prepared = build.value;
    const workers = String(
      Math.min(
        9,
        Math.max(1, Math.min(shard?.workers ?? journeyWorkersPerShard, availableParallelism())),
      ),
    );
    const journeyArgs = [
      "scripts/journeys.ts",
      "--side",
      input.side,
      "--product",
      product,
      "--commit",
      commit,
      "--workers",
      workers,
      "--evidence",
      evidence,
      ...files,
    ];
    const run =
      prepared === 0 && files.length > 0
        ? yield* timed(
            (() => {
              const inside = insideNamespace(process.execPath, journeyArgs);
              return runLogged(input.root, inside.command, inside.args, runLog, {
                JOURNEY_ONLY: only.join(","),
                [imageWaitFileVariable]: imageWaitFile,
              });
            })(),
          )
        : { value: -1, ms: 0 };
    const network =
      run.value === -1 ? Option.none() : yield* readNetwork(path.join(evidence, input.side, "run"));
    const runText = (yield* fs.exists(runLog)) ? yield* fs.readFileString(runLog) : "";
    const seed = seedOf(runText);
    const planned = input.plan.journeys.planned.filter((journey) => only.includes(journey.id));
    const outcomes: Array<JourneyOutcome> = [];
    const times: Array<JourneyTime> = [];
    for (const journey of planned) {
      const file = path.join(evidence, input.side, journey.id, "result.json");
      const result = (yield* fs.exists(file))
        ? Schema.decodeUnknownOption(JourneyResultJson)(yield* fs.readFileString(file))
        : Option.none();
      const declared = declaredJourneys.find((candidate) => candidate.id === journey.id);
      if (Option.isNone(result)) {
        outcomes.push({
          journey: journey.id,
          file: journey.file,
          status: "not-run",
          durationMs: 0,
          checkpoints: [],
          detail:
            build.value !== 0
              ? `the ${sideTitle(input.side)} build failed, so the journey did not run`
              : "the journey left no result",
        });
        continue;
      }
      if (result.value.startedAtMs !== undefined)
        times.push({
          journey: journey.id,
          startedAtMs: result.value.startedAtMs,
          durationMs: result.value.durationMs,
        });
      const reached = result.value.checkpoints;
      const treeMismatch = /Snapshot .* mismatched/u.test(result.value.detail ?? "");
      const failedAt =
        result.value.status !== "failed"
          ? undefined
          : treeMismatch && reached.length > 0
            ? reached.at(-1)
            : declared?.checkpoints.find((checkpoint) => !reached.includes(checkpoint.id))?.id;
      outcomes.push({
        journey: journey.id,
        file: journey.file,
        status: result.value.status,
        durationMs: result.value.durationMs,
        checkpoints: reached,
        ...(failedAt === undefined ? {} : { failedAt }),
        ...(result.value.detail === undefined ? {} : { detail: result.value.detail }),
      });
    }
    const labRunFile = path.join(evidence, input.side, "run", "run.json");
    const labRun = (yield* fs.exists(labRunFile))
      ? parseLabRun(yield* fs.readFileString(labRunFile))
      : undefined;
    const deathsPath = path.join(evidence, input.side, "hosted", workerDeathsFile);
    const deaths = (yield* fs.exists(deathsPath))
      ? Schema.decodeUnknownSync(WorkerDeathsJson)(yield* fs.readFileString(deathsPath))
      : [];
    const { outcomes: judged, died } = withWorkerDeaths(
      withTestResults(outcomes, labRun),
      times,
      deaths,
    );
    const productFailed = productFailureOf({
      side: input.side,
      buildCode: build.value,
      buildLog: (yield* fs.exists(buildLog)) ? yield* fs.readFileString(buildLog) : "",
      runCode: run.value,
      runLog: runText,
      outcomes: judged,
      run: labRun,
      ...(yield* Effect.gen(function* () {
        const logPath = startLogPathOf(runText);
        if (logPath === undefined || !(yield* fs.exists(logPath))) return {};
        return { startLog: yield* fs.readFileString(logPath) };
      })),
    });
    const replay = `JOURNEY_ONLY=${only.join(",")} ${seed === undefined ? "" : `LAB_SEED=${seed} `}bun run journeys${input.side === "before" ? ` --side before --product <base build> --commit ${commit}` : ""} ${files.join(" ")}`;
    const sideRun: JourneySideRun = {
      side: input.side,
      shard: input.shard,
      commit,
      files,
      ...(seed === undefined ? {} : { seed }),
      isolation: namespaceName(),
      buildMs: build.ms,
      runMs: run.ms,
      ...machine,
      ...imageWaitOf(
        (yield* fs.exists(imageWaitFile)) ? yield* fs.readFileString(imageWaitFile) : undefined,
        run.value !== -1 &&
          (shard?.pool === "self-host" || only.some((id) => id.endsWith("-self-host"))),
      ),
      overlays,
      outcomes: judged,
      replay,
      ...(productFailed === undefined ? {} : { productFailed }),
      ...(died.length === 0 ? {} : { productDied: died }),
      ...(Option.isSome(network) ? { network: network.value } : {}),
    };
    return { sideRun, buildCode: prepared, runCode: run.value, buildLog, runLog };
  });

export const journeyGuidance = (run: JourneySideRun) =>
  run.outcomes
    .filter((outcome) => outcome.status !== "passed")
    .flatMap((outcome) => {
      const where = outcome.failedAt === undefined ? "" : ` at checkpoint ${outcome.failedAt}`;
      const lines = [
        `✗ journey ${outcome.journey} (${sideTitle(run.side)})${outcome.status === "not-run" ? " did not run" : ` failed${where}`}`,
      ];
      if (outcome.detail !== undefined)
        lines.push(
          ...outcome.detail
            .split("\n")
            .slice(0, 16)
            .map((line) => `  ${line}`),
        );
      if (run.side === "after" && outcome.status === "failed") {
        lines.push(
          `  replay: JOURNEY_ONLY=${outcome.journey} ${run.replay.replace(/^JOURNEY_ONLY=\S+ /u, "").replace(/ journeys\/test\/\S+/gu, "")} ${outcome.file}`,
        );
        if (outcome.failedAt !== undefined)
          lines.push(
            `  if this change is meant to move ${outcome.failedAt}: run bun run journeys --update ${outcome.file}, review journeys/test/__journeys__/${outcome.journey}/${outcome.failedAt}.aria.yml, and commit it; otherwise fix the product`,
          );
      }
      if (run.side === "before")
        lines.push(
          "  this is the base side: it cannot fail the gate, but the proof has no before for this journey and is inconclusive",
        );
      return lines;
    });

export const journeyStepResult = (input: {
  readonly run: JourneySideRun;
  readonly buildCode: number;
  readonly runCode: number;
  readonly startedAtMs: number;
  readonly buildTail: string;
  readonly runTail: string;
  readonly key: string;
  readonly newJourneys: ReadonlySet<string>;
}): StepResult => {
  const { run } = input;
  const excused = (outcome: JourneyOutcome) =>
    run.productFailed === undefined &&
    run.side === "before" &&
    input.newJourneys.has(outcome.journey);
  const failing = run.outcomes.filter((outcome) => outcome.status !== "passed");
  const counted = failing.filter((outcome) => !excused(outcome));
  const nothing = run.files.length === 0;
  const offNetwork =
    nothing || input.buildCode !== 0 || input.runCode === -1
      ? undefined
      : networkProblem(Option.fromNullishOr(run.network), `journeys on ${sideTitle(run.side)}`);
  const died = run.productDied ?? [];
  const failed =
    input.buildCode !== 0 ||
    counted.length > 0 ||
    offNetwork !== undefined ||
    run.productFailed !== undefined ||
    died.length > 0;
  const deathCause = died.map((death) => death.cause).join("\n");
  const unexplained = input.runCode !== 0 && failing.length === 0 && !nothing;
  const passedOutcome = !failed && !unexplained;
  const title = `journeys on ${sideTitle(run.side)}, machine ${run.shard}`;
  const guidance = journeyGuidance(run);
  const excusedNote = failing.filter(excused).map((outcome) => outcome.journey);
  return {
    id: journeyStepId(run.side, run.shard),
    title,
    group: "journeys",
    outcome: passedOutcome ? "passed" : "failed",
    startedAtMs: input.startedAtMs,
    durationMs: run.buildMs + run.runMs,
    inputs: { key: input.key, fineKey: input.key, fineWouldReuse: false },
    reproduce: run.replay,
    log: `logs/journeys-${run.side}-run.log`,
    ...(passedOutcome
      ? excusedNote.length === 0
        ? {}
        : {
            next: `New in this change, so failing on the base is expected and shown without a before: ${excusedNote.join(", ")}`,
          }
      : {
          tail:
            run.productFailed !== undefined
              ? `${run.productFailed}\n${input.buildCode !== 0 ? input.buildTail : input.runTail}`
              : died.length > 0
                ? `${deathCause}\n${guidance.length > 0 ? guidance.join("\n") : input.runTail}`
                : offNetwork !== undefined
                  ? `${offNetwork}\n${input.runTail}`
                  : input.buildCode !== 0
                    ? input.buildTail
                    : guidance.length > 0
                      ? guidance.join("\n")
                      : input.runTail,
          next:
            run.productFailed !== undefined
              ? run.side === "after"
                ? `${run.productFailed[0]!.toUpperCase()}${run.productFailed.slice(1)}. That is a failure of the change: its product has to build and start on every machine. Reproduce: ${input.buildCode !== 0 ? "bun run journeys:build" : run.replay}`
                : `${run.productFailed[0]!.toUpperCase()}${run.productFailed.slice(1)}. Nothing was compared on this machine, so the proof needs its owner's review; the gate does not fail for it and the verdict is the head side's.`
              : died.length > 0
                ? run.side === "after"
                  ? `${died[0]!.cause}. A Cloud worker that dies under the journeys' load is a failure of the change, and every journey that failed from that moment on is named with it, since a replacement can leave later requests hanging for up to 120 s. Cloud's log is hosted/cloud.log in this machine's evidence. Reproduce: ${run.replay}`
                  : `${died[0]!.cause}. What this machine compared after that is in doubt, so the proof needs its owner's review; the gate does not fail for it and the verdict is the head side's.`
                : offNetwork !== undefined
                  ? `${offNetwork} A verdict needs a loopback-only run; replay with ${run.replay} (it isolates itself and names the process).`
                  : input.buildCode !== 0
                    ? `The ${sideTitle(run.side)} build failed before any journey ran. ${run.side === "after" ? "Reproduce: bun run journeys:build" : `Reproduce: bun run journeys:base --base ${run.commit} --out <scratch>`}`
                    : run.side === "after"
                      ? "A journey failed on this change. Each failure below names the checkpoint, the tree that differed, and how to replay it."
                      : "A journey failed on the base commit. The gate does not fail for it; the proof shows no before and is inconclusive.",
        }),
    ...(run.side === "before" ? { blocking: false } : {}),
  };
};

export const tailOf = (text: string) => tail(text);
