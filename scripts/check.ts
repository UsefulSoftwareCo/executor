import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Clock, Console, Effect, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const installedBeforeTheChecksReadThem: ReadonlyArray<readonly [name: string, command: string]> = [
  ["apps 2 install", "bun install --cwd packages/apps-next --frozen-lockfile"],
];

const steps: ReadonlyArray<readonly [name: string, command: string]> = [
  ["conflict markers", "node scripts/check-conflict-markers.ts"],
  ["dependency patches", "bun run patches:check"],
  ["engine refusals", "node scripts/check-engine-refusals.ts"],
  ["exact versions", "bun run versions:check"],
  ["format", "bun run format:check"],
  ["lint", "bun run lint"],
  ["lint rule fixtures", "node scripts/check-lint-rules.ts"],
  ["typecheck", "bun run typecheck"],
  ["host protocols", "bun run apps:protocols"],
  ["app telemetry", "bun run apps:telemetry"],
  ["API errors", "bun run api:errors"],
  ["client families", "node scripts/check-client-families.ts"],
  ["auth rate limit", "bun run auth:rate-limit"],
  ["cloud jurisdiction", "bun run cloud:jurisdiction"],
  ["browser scripts", "node packages/apps/scripts/browser-scripts.mjs --check"],
  ["Executor skill texts", "node packages/app-templates/scripts/executor-intro.ts --check"],
  ["apps skill samples", "node packages/apps-next/testing/skill-samples.ts --check"],
  ["apps 2 framework reference", "node packages/apps-next/scripts/reference.mjs --check"],
  ["apps 2 pins", "node scripts/check-apps-pins.ts"],
  ["no tests outside e2e", "node scripts/check-no-unit-tests.ts"],
  ["storage versions", "node packages/sdk/scripts/check-storage-versions.ts"],
  [
    "a cut build read holds up no later load",
    "node apps/hosted/cloud/scripts/check-build-read-holder.ts",
  ],
  ["local data steps", "node scripts/check-local-data-steps.ts"],
  ["new-format platform copies", "node apps/hosted/cloud/scripts/check-apps-platform-copies.ts"],
  ["new format off: whole API documents", "bun scripts/check-apps-off-document.ts"],
  ["e2e boundary", "node e2e/check-boundary.ts"],
  ["from-source scenarios", "node scripts/check-from-source.ts"],
  ["plan reasons name only scenarios that run", "node scripts/check-plan-claims.ts"],
  ["apps' subpath dependencies", "node scripts/check-apps-subpath-dependencies.ts"],
  ["view crossings", "node scripts/check-view-crossings.ts"],
  ["words kept out of the public export", "node scripts/check-exported-words.ts"],
  ["app host approval lifetime", "node scripts/check-apps-host-approval-lifetime.ts"],
  [
    "search targets and unlinked accounts are the app host's",
    "node scripts/check-search-targets.ts",
  ],
];

const runStep = ([name, command]: readonly [string, string]) =>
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
    const prepared = yield* Effect.forEach(installedBeforeTheChecksReadThem, runStep);
    const results = prepared.every((result) => result.passed)
      ? yield* Effect.forEach(steps, runStep, { concurrency: "unbounded" })
      : prepared;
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
