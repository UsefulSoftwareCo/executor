import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Clock, Console, Effect, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { checkSteps } from "../ci/src/contracts/checks.ts";

const runStep = ({ name, command }: { readonly name: string; readonly command: string }) =>
  Effect.gen(function* () {
    const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
    const start = yield* Clock.currentTimeMillis;
    const child = yield* processes.spawn(
      ChildProcess.make("sh", ["-c", command], { stdin: "ignore", extendEnv: true }),
    );
    const [output, exitCode] = yield* Effect.all(
      [child.all.pipe(Stream.decodeText(), Stream.mkString), child.exitCode],
      { concurrency: "unbounded" },
    );
    const seconds = ((yield* Clock.currentTimeMillis) - start) / 1000;
    const passed = Number(exitCode) === 0;
    yield* Console.log(
      `\n=== ${passed ? "pass" : "FAIL"}  ${name} (${seconds.toFixed(1)} s): ${command}\n${output.trimEnd()}`,
    );
    return { name, passed, seconds };
  }).pipe(Effect.scoped);

NodeRuntime.runMain(
  Effect.gen(function* () {
    const start = yield* Clock.currentTimeMillis;
    const appsBuild = yield* Effect.cached(
      runStep({ name: "apps build", command: "bun run apps:build" }),
    );
    const appsNextInstall = yield* Effect.cached(
      runStep({
        name: "apps 2 install",
        command: "bun install --cwd packages/apps-next --frozen-lockfile",
      }),
    );
    const results = yield* Effect.forEach(
      checkSteps,
      (step) =>
        Effect.all([
          step.needsAppsBuild ? appsBuild : Effect.succeed({ passed: true }),
          step.needsAppsNextInstall === true ? appsNextInstall : Effect.succeed({ passed: true }),
        ]).pipe(
          Effect.flatMap((prepared) =>
            prepared.every((before) => before.passed)
              ? runStep(step)
              : Effect.succeed({ name: step.name, passed: false, seconds: 0 }),
          ),
        ),
      { concurrency: "unbounded" },
    );
    const seconds = ((yield* Clock.currentTimeMillis) - start) / 1000;
    const failed = results.filter((result) => !result.passed);
    yield* Console.log(
      `\n${results.length - failed.length} of ${results.length} checks passed in ${seconds.toFixed(1)} s; slowest: ${results
        .toSorted((a, b) => b.seconds - a.seconds)
        .slice(0, 3)
        .map((result) => `${result.name} ${result.seconds.toFixed(1)} s`)
        .join(", ")}.`,
    );
    if (failed.length > 0) {
      yield* Console.log(`Failed: ${failed.map((result) => result.name).join(", ")}.`);
      process.exitCode = 1;
    }
  }).pipe(Effect.provide(NodeServices.layer)),
);
