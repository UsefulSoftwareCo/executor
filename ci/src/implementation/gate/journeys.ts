import { availableParallelism } from "node:os";
import { imageWaitOf, machineTimesOf } from "./machine-costs.ts";
import { imageWaitFileVariable } from "../../../../lab/src/contracts/images.ts";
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
import { JourneyResult, evidenceSubdirectory } from "../../../../lab/src/contracts/journey.ts";
import { journeys as declaredJourneys } from "../../../../journeys/src/journeys/index.ts";
import {
  StepId,
  type GatePlan,
  type JourneyOutcome,
  type JourneySideRun,
  type StepResult,
} from "../../contracts/gate.ts";
import { journeyWorkersPerShard } from "../../contracts/gate-paths.ts";
import { insideNamespace, namespaceName, networkProblem, readNetwork } from "./namespace.ts";

const JourneyResultJson = Schema.fromJsonString(JourneyResult);

export const journeyStepId = (shard: number) =>
  Schema.decodeSync(StepId)(`journeys-after-${shard}`);

export const journeyStepTitle = (shard: number) => `journeys, machine ${shard}`;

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

export const runJourneys = (input: {
  readonly root: string;
  readonly plan: GatePlan;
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
    const buildLog = path.join(logs, "journeys-after-build.log");
    const runLog = path.join(logs, "journeys-after-run.log");
    const commit = input.plan.commits.head;
    const results = path.join(evidence, evidenceSubdirectory);
    yield* Console.log(
      `gate: journeys on ${commit.slice(0, 10)}, machine ${input.shard}: ${files.join(", ")}`,
    );
    const build = yield* timed(
      runLogged(
        input.root,
        "bun",
        ["run", shard?.pool === "desktop" ? "journeys:build:desktop" : "journeys:build"],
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
      "--product",
      input.root,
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
      run.value === -1 ? Option.none() : yield* readNetwork(path.join(results, "run"));
    const runText = (yield* fs.exists(runLog)) ? yield* fs.readFileString(runLog) : "";
    const seed = seedOf(runText);
    const planned = input.plan.journeys.planned.filter((journey) => only.includes(journey.id));
    const outcomes: Array<JourneyOutcome> = [];
    const times: Array<JourneyTime> = [];
    for (const journey of planned) {
      const file = path.join(results, journey.id, "result.json");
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
              ? "the build failed, so the journey did not run"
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
    const labRunFile = path.join(results, "run", "run.json");
    const labRun = (yield* fs.exists(labRunFile))
      ? parseLabRun(yield* fs.readFileString(labRunFile))
      : undefined;
    const deathsPath = path.join(results, "hosted", workerDeathsFile);
    const deaths = (yield* fs.exists(deathsPath))
      ? Schema.decodeUnknownSync(WorkerDeathsJson)(yield* fs.readFileString(deathsPath))
      : [];
    const { outcomes: judged, died } = withWorkerDeaths(
      withTestResults(outcomes, labRun),
      times,
      deaths,
    );
    const productFailed = productFailureOf({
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
    const replay = `JOURNEY_ONLY=${only.join(",")} ${seed === undefined ? "" : `LAB_SEED=${seed} `}bun run journeys ${files.join(" ")}`;
    const sideRun: JourneySideRun = {
      side: "after",
      shard: input.shard,
      commit,
      overlays: [],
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
        `✗ journey ${outcome.journey}${outcome.status === "not-run" ? " did not run" : ` failed${where}`}`,
      ];
      if (outcome.detail !== undefined)
        lines.push(
          ...outcome.detail
            .split("\n")
            .slice(0, 16)
            .map((line) => `  ${line}`),
        );
      if (outcome.status === "failed") {
        lines.push(
          `  replay: JOURNEY_ONLY=${outcome.journey} ${run.replay.replace(/^JOURNEY_ONLY=\S+ /u, "").replace(/ journeys\/test\/\S+/gu, "")} ${outcome.file}`,
        );
        if (outcome.failedAt !== undefined)
          lines.push(
            `  if this change is meant to move ${outcome.failedAt}: run bun run journeys --update ${outcome.file}, review journeys/test/__journeys__/${outcome.journey}/${outcome.failedAt}.aria.yml, and commit it; otherwise fix the product`,
          );
      }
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
}): StepResult => {
  const { run } = input;
  const failing = run.outcomes.filter((outcome) => outcome.status !== "passed");
  const nothing = run.files.length === 0;
  const offNetwork =
    nothing || input.buildCode !== 0 || input.runCode === -1
      ? undefined
      : networkProblem(Option.fromNullishOr(run.network), "journeys");
  const died = run.productDied ?? [];
  const failed =
    input.buildCode !== 0 ||
    failing.length > 0 ||
    offNetwork !== undefined ||
    run.productFailed !== undefined ||
    died.length > 0;
  const deathCause = died.map((death) => death.cause).join("\n");
  const unexplained = input.runCode !== 0 && failing.length === 0 && !nothing;
  const passedOutcome = !failed && !unexplained;
  const guidance = journeyGuidance(run);
  return {
    id: journeyStepId(run.shard),
    title: journeyStepTitle(run.shard),
    group: "journeys",
    outcome: passedOutcome ? "passed" : "failed",
    startedAtMs: input.startedAtMs,
    durationMs: run.buildMs + run.runMs,
    inputs: { key: input.key, fineKey: input.key, fineWouldReuse: false },
    reproduce: run.replay,
    log: "logs/journeys-after-run.log",
    ...(passedOutcome
      ? {}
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
              ? `${run.productFailed[0]!.toUpperCase()}${run.productFailed.slice(1)}. That is a failure of the change: its product has to build and start on every machine. Reproduce: ${input.buildCode !== 0 ? "bun run journeys:build" : run.replay}`
              : died.length > 0
                ? `${died[0]!.cause}. A Cloud worker that dies under the journeys' load is a failure of the change, and every journey that failed from that moment on is named with it, since a replacement can leave later requests hanging for up to 120 s. Cloud's log is hosted/cloud.log in this machine's evidence. Reproduce: ${run.replay}`
                : offNetwork !== undefined
                  ? `${offNetwork} A verdict needs a loopback-only run; replay with ${run.replay} (it isolates itself and names the process).`
                  : input.buildCode !== 0
                    ? "The build failed before any journey ran. Reproduce: bun run journeys:build"
                    : "A journey failed on this change. Each failure below names the checkpoint, the tree that differed, and how to replay it.",
        }),
  };
};

export const tailOf = (text: string) => tail(text);
