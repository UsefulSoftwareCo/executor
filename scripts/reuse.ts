import { spawn } from "node:child_process";
import { constants } from "node:os";
import { join, relative } from "node:path";
import {
  changedSinceRecorded,
  findResult,
  keepRecord,
  lookIn,
  recordedHere,
  shareResult,
  type Known,
  type Result,
} from "../ci/src/implementation/reuse/results.ts";
import { restoreStep } from "../ci/src/implementation/reuse/restore.ts";
import { alwaysInFull, checkout } from "../ci/src/implementation/reuse/setup.ts";
import {
  appsBuild,
  frameworkBuild,
  steps,
  type Step,
} from "../ci/src/implementation/reuse/steps.ts";
import { printWarnings, report } from "./typecheck-report.ts";
import { typecheckProjects, typecheckStep } from "./typecheck-projects.ts";

const [target = "", ...options] = process.argv.slice(2);
const place = checkout();

const run = (command: string, args: ReadonlyArray<string>, cwd = place.root) =>
  new Promise<number>((resolve, reject) => {
    const child = spawn(command, [...args], { cwd, stdio: "inherit" });
    const pass = (signal: NodeJS.Signals) => child.kill(signal);
    process.on("SIGTERM", pass);
    process.on("SIGHUP", pass);
    process.on("SIGINT", () => undefined);
    child.on("error", reject);
    child.on("close", (code, signal) =>
      resolve(code ?? 128 + (signal === null ? 1 : constants.signals[signal])),
    );
  });

const orInFull = <A>(look: Promise<A | undefined>): Promise<A | undefined> =>
  look.catch((error: unknown) => {
    console.log(`Finished results cannot be used, so this runs in full: ${String(error)}`);
    return undefined;
  });

const share = async (all: ReadonlyArray<Known>) => {
  const look = lookIn(place);
  for (const known of all) {
    const result = await recordedHere(place, known, look);
    if (result !== undefined && (await shareResult(place, result)) === "only-here") {
      console.log("This checkout holds a build from a rented machine, so its results stay here.");
      return;
    }
  }
};

const offer = (all: ReadonlyArray<Known>) =>
  share(all).catch((error: unknown) => {
    console.log(`Other checkouts cannot reuse this result: ${String(error)}`);
  });

const build = async (step: Step): Promise<number> => {
  if (alwaysInFull(options))
    return run("node", [relative(step.directory, step.entry)], join(place.root, step.directory));
  const found = await orInFull(restoreStep(place, step));
  if (found !== undefined) {
    console.log(
      `${step.id}: nothing it reads changed, so the finished result is used. --fresh builds in full.`,
    );
    return 0;
  }
  const changed = await changedSinceRecorded(place, step.id, lookIn(place));
  if (changed !== undefined) console.log(`${step.id}: ${changed} changed since the last build.`);
  if (step.id === frameworkBuild.id) await orInFull(restoreStep(place, appsBuild));
  const code = options.includes("--here")
    ? await run(process.execPath, ["ci/src/implementation/reuse/run.ts", step.id])
    : await run("bun", ["run", `record:${step.id}`]);
  if (code === 0) await offer([step]);
  return code;
};

const typecheck = async (): Promise<number> => {
  const args = ["scripts/typecheck.ts", ...options];
  if (alwaysInFull(options)) return run("node", args);
  const started = performance.now();
  const look = lookIn(place);
  const prepared = await orInFull(restoreStep(place, frameworkBuild, look));
  if (prepared === undefined) await orInFull(restoreStep(place, appsBuild, look));
  const checks = typecheckProjects().map(typecheckStep);
  const found: Array<Result> = [];
  for (const check of checks) {
    const result = await orInFull(findResult(place, check, look));
    if (result === undefined) continue;
    await keepRecord(place, result);
    found.push(result);
  }
  if (prepared !== undefined && found.length === checks.length) {
    for (const { step: id, text } of found)
      report(id.replace("typecheck:", "tsc-rs -p "), "ok, nothing it reads changed", [text], 0);
    printWarnings();
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    console.log(
      `\nTypechecked ${found.length} of ${checks.length} projects in ${seconds}s: nothing they read changed. --fresh checks in full.`,
    );
    return 0;
  }
  const code = await run("node", args);
  await offer([frameworkBuild, ...checks]);
  return code;
};

const step = steps.get(target);
if (step === undefined && target !== "typecheck")
  throw new Error(
    `Nothing to reuse for ${target}. Known: ${[...steps.keys()].join(", ")}, typecheck.`,
  );
process.exitCode = step === undefined ? await typecheck() : await build(step);
