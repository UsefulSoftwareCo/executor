import { forgeOutputSwitches } from "./forge-github-env.ts";
import { Clock, Console, DateTime, Deferred, Effect, FileSystem, Option, Path } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import {
  knownResultVersion,
  canReuseKnownResult,
  shouldRecordKnownResult,
  type KnownOutcome,
  type StepDefinition,
  type StepId,
  type StepResult,
  type TestSummary,
} from "../../contracts/gate.ts";
import { stepKeys, type Platform, type WorkspaceGraph } from "./inputs.ts";
import type { KnownStore } from "./known.ts";
import { insideNamespace, networkFile, networkProblem, readNetwork } from "./namespace.ts";
import { hostedStepId, testStepId } from "./steps.ts";
import { failuresTail, readTestSummary } from "./tests.ts";
import { flakeEventOf, renderFlakeEvent } from "./watch.ts";

export type RunInput = {
  readonly root: string;
  readonly outDirectory: string;
  readonly steps: ReadonlyArray<StepDefinition>;
  readonly known: KnownStore;
  readonly tree: string;
  readonly commit: string;
  readonly runUrl: string | undefined;
  readonly platform: Platform;
  readonly graph: WorkspaceGraph;
  readonly testRoots: ReadonlyArray<string>;
  readonly startedAt: number;
};

type Settled = { readonly outcome: KnownOutcome | "not-run" };

const tailLines = 60;

const settledOf = (result: StepResult): Settled => ({
  outcome:
    result.outcome === "reused"
      ? (result.reusedOutcome ?? "failed")
      : result.outcome === "not-run"
        ? "not-run"
        : result.outcome,
});

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

const icon = (result: StepResult) =>
  result.outcome === "passed"
    ? "✓"
    : result.outcome === "failed"
      ? "✗"
      : result.outcome === "reused"
        ? result.reusedOutcome === "failed"
          ? "✗ (reused)"
          : "✓ (reused)"
        : "–";

const readTail = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    if (!(yield* fs.exists(file))) return "";
    const lines = (yield* fs.readFileString(file)).trimEnd().split("\n");
    return lines.slice(-tailLines).join("\n");
  });

export const asAPersonRunsIt = (environment: NodeJS.ProcessEnv) =>
  Object.fromEntries(
    Object.entries(environment).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined && !forgeOutputSwitches.has(entry[0]),
    ),
  );

const execute = (input: RunInput, step: StepDefinition, log: string, labResults: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const { command, args } = insideNamespace("sh", ["-c", 'eval "$GATE_STEP"']);
    const child = yield* spawner.spawn(
      ChildProcess.make(
        "sh",
        ["-c", 'exec >"$GATE_LOG" 2>&1; exec "$@"', "gate", command, ...args],
        {
          cwd: input.root,
          env: {
            ...asAPersonRunsIt(process.env),
            GATE_LOG: log,
            GATE_STEP: step.run,
            LAB_RESULTS_DIR: labResults,
            FORCE_COLOR: "0",
          },
          extendEnv: false,
          stdin: "ignore",
        },
      ),
    );
    return Number(yield* child.exitCode);
  }).pipe(
    Effect.scoped,
    Effect.map((code) => ({ code, started: true as const })),
    Effect.catch((error) => Effect.succeed({ code: -1, started: false as const, error })),
  );

export const runSteps = (input: RunInput) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const fs = yield* FileSystem.FileSystem;
    const logs = path.join(input.outDirectory, "logs");
    const labResultsRoot = path.join(input.outDirectory, "lab-results");
    yield* fs.makeDirectory(logs, { recursive: true });
    const settled = new Map<StepId, Deferred.Deferred<Settled>>();
    for (const step of input.steps) settled.set(step.id, yield* Deferred.make<Settled>());
    let tests: TestSummary | undefined;

    const lookUp = (step: StepDefinition) =>
      Effect.gen(function* () {
        const keys = yield* stepKeys({
          root: input.root,
          tree: input.tree,
          platform: input.platform,
          step,
          graph: input.graph,
          tests: input.testRoots,
        });
        const [exact, fine] = yield* Effect.all(
          [input.known.exact(step.id, keys.key), input.known.fine(step.id, keys.fineKey)],
          { concurrency: 2 },
        );
        return {
          step,
          keys,
          inputs: { ...keys, fineWouldReuse: Option.isSome(fine) },
          known: Option.filter(exact, (result) => canReuseKnownResult(step, result)),
          timedOutBefore: Option.filter(exact, ({ timedOut }) => timedOut === true),
        };
      });
    const lookedUp = yield* Effect.forEach(input.steps, lookUp, { concurrency: "unbounded" });
    const runsAgain = ({ step, known }: (typeof lookedUp)[number]): boolean =>
      Option.match(known, {
        onNone: () => true,
        onSome: ({ outcome }) =>
          outcome === "passed" &&
          lookedUp.some((other) => other.step.needs.includes(step.id) && runsAgain(other)),
      });

    const nameFlake = ({ step, timedOutBefore }: (typeof lookedUp)[number], result: StepResult) =>
      Effect.gen(function* () {
        if (Option.isNone(timedOutBefore) || result.outcome !== "passed") return;
        const event = flakeEventOf({
          commit: input.commit,
          tree: input.tree,
          step: result,
          observedTests: step.id === testStepId ? tests : undefined,
          recorded: timedOutBefore.value,
          runUrl: input.runUrl,
          observedAt: DateTime.formatIso(yield* DateTime.now),
        });
        if (event !== undefined) yield* Console.log(renderFlakeEvent(event));
      });

    const one = (looked: (typeof lookedUp)[number]) => {
      const { step, keys, inputs } = looked;
      return Effect.gen(function* () {
        const base = {
          id: step.id,
          title: step.title,
          group: step.group,
          inputs,
          reproduce: step.reproduce,
        };
        if (Option.isSome(looked.known) && !runsAgain(looked)) {
          const known = looked.known.value;
          if (step.id === testStepId && known.tests !== undefined) tests = known.tests;
          const offset = (yield* Clock.currentTimeMillis) - input.startedAt;
          const result: StepResult = {
            ...base,
            outcome: "reused",
            reusedOutcome: known.outcome,
            startedAtMs: offset,
            durationMs: 0,
            reusedFrom: {
              commit: known.commit,
              ...(known.runUrl === undefined ? {} : { runUrl: known.runUrl }),
              recordedAt: known.recordedAt,
              durationMs: known.durationMs,
            },
            ...(known.failure === undefined ? {} : { tail: known.failure }),
            ...(known.outcome === "failed"
              ? {
                  next: `These exact inputs already failed at ${known.commit.slice(0, 10)}; the same inputs give the same result, so the step was not run again. Reproduce locally: ${step.reproduce}`,
                }
              : {}),
          };
          return result;
        }
        const needs = yield* Effect.forEach(step.needs, (need) => {
          const deferred = settled.get(need);
          return deferred === undefined
            ? Effect.succeed({ need, outcome: "passed" as const })
            : Deferred.await(deferred).pipe(Effect.map((done) => ({ need, ...done })));
        });
        const blocked = needs.filter((need) => need.outcome !== "passed");
        const started = (yield* Clock.currentTimeMillis) - input.startedAt;
        if (blocked.length > 0) {
          const names = blocked.map((need) => need.need).join(", ");
          return {
            ...base,
            outcome: "not-run",
            startedAtMs: started,
            durationMs: 0,
            next: `Not run because ${names} did not pass. Fix that first.`,
          } satisfies StepResult;
        }
        yield* Console.log(`gate: start ${step.title}`);
        const log = path.join(logs, `${step.id}.log`);
        const labResults = path.join(labResultsRoot, step.id);
        const suiteResults =
          step.suiteResults === undefined
            ? undefined
            : step.suiteResults === "lab"
              ? labResults
              : path.join(input.root, step.suiteResults);
        if (suiteResults !== undefined)
          yield* fs.remove(path.join(suiteResults, networkFile), { force: true });
        const begin = yield* Clock.currentTimeMillis;
        const ran = yield* execute(input, step, log, labResults);
        const durationMs = (yield* Clock.currentTimeMillis) - begin;
        const network =
          suiteResults === undefined ? Option.none() : yield* readNetwork(suiteResults);
        const offNetwork =
          suiteResults !== undefined && ran.started
            ? networkProblem(network, step.reproduce)
            : undefined;
        const passed = ran.started && ran.code === 0 && offNetwork === undefined;
        const logTail = passed
          ? undefined
          : ran.started
            ? yield* readTail(log)
            : `The step could not be started: ${String(ran.error)}`;
        const runTail =
          offNetwork === undefined || logTail === undefined ? logTail : `${offNetwork}\n${logTail}`;
        const hostedFailures =
          step.id === hostedStepId && !passed
            ? yield* readTestSummary(path.join(labResults, "run.json"), step.reproduce)
            : Option.none<TestSummary>();
        const tail =
          Option.isSome(hostedFailures) && hostedFailures.value.failures.length > 0
            ? failuresTail(hostedFailures.value, runTail)
            : runTail;
        if (step.id === testStepId) {
          const summary = yield* readTestSummary(path.join(labResults, "run.json"));
          if (Option.isSome(summary)) tests = summary.value;
        }
        const failedTests =
          passed || offNetwork !== undefined
            ? undefined
            : step.id === testStepId
              ? tests
              : Option.getOrUndefined(hostedFailures);
        const timedOut = failedTests?.onlyTimedOut === true;
        const deterministic = ran.started && ran.code >= 0 && ran.code < 128;
        if (shouldRecordKnownResult(step, deterministic, tests))
          yield* input.known.record(
            {
              schema: knownResultVersion,
              step: step.id,
              key: keys.key,
              outcome: passed ? "passed" : "failed",
              durationMs,
              commit: input.commit,
              ...(input.runUrl === undefined ? {} : { runUrl: input.runUrl }),
              recordedAt: DateTime.formatIso(yield* DateTime.now),
              ...(tail === undefined ? {} : { failure: tail }),
              ...(step.id === testStepId && tests !== undefined ? { tests } : {}),
              ...(timedOut ? { timedOut } : {}),
            },
            keys.fineKey,
          );
        return {
          ...base,
          outcome: passed ? "passed" : "failed",
          startedAtMs: started,
          durationMs,
          log: path.relative(input.outDirectory, log),
          ...(tail === undefined ? {} : { tail }),
          ...(Option.isSome(network) ? { network: network.value } : {}),
          ...(passed
            ? {}
            : {
                next:
                  offNetwork !== undefined
                    ? `${offNetwork} Reproduce locally: ${step.reproduce} (it isolates itself; scripts/no-network.ts names the process).`
                    : deterministic
                      ? `Reproduce locally: ${step.reproduce}`
                      : `The step was stopped by signal or could not start (exit ${ran.code}); the result was not recorded. Reproduce locally: ${step.reproduce}`,
              }),
        } satisfies StepResult;
      }).pipe(
        Effect.tap((result) =>
          Effect.all([
            Deferred.succeed(settled.get(step.id)!, settledOf(result)),
            Console.log(
              `gate: ${icon(result)} ${result.title} ${result.outcome === "reused" ? `(ran ${seconds(result.reusedFrom?.durationMs ?? 0)} at ${result.reusedFrom?.commit.slice(0, 10)})` : seconds(result.durationMs)}`,
            ),
            nameFlake(looked, result),
          ]),
        ),
      );
    };

    const results = yield* Effect.forEach(lookedUp, one, { concurrency: "unbounded" });
    return { steps: results, tests };
  });
