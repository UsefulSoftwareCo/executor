import { spawn, type ChildProcess } from "node:child_process";
import { constants } from "node:os";
import {
  begin,
  fileClock,
  forgetResult,
  lookIn,
  recordedHere,
  recordResult,
  type Moment,
} from "../ci/src/implementation/reuse/results.ts";
import { alwaysInFull, checkout } from "../ci/src/implementation/reuse/setup.ts";
import { concurrency, printWarnings, report } from "./typecheck-report.ts";
import { typecheckProjects, typecheckStep, type Project, type Step } from "./typecheck-projects.ts";

const reuse = !alwaysInFull(process.argv.slice(2));
const projects = typecheckProjects(!reuse);
const place = checkout();
const started = await begin(place);

type Result = {
  readonly name: string;
  readonly code: number;
  readonly started?: Moment;
};

const running = new Set<ChildProcess>();
let stoppedBy: NodeJS.Signals | undefined;
const killAll = (signal: NodeJS.Signals) => {
  for (const child of running) child.kill(signal);
};
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => {
    stoppedBy ??= signal;
    killAll(signal);
    setTimeout(() => killAll("SIGKILL"), 1_000).unref();
  });
}
process.on("exit", () => killAll("SIGKILL"));

type Printed = Result & {
  readonly streams: ReadonlyArray<string>;
  readonly program: ReadonlySet<string>;
};

const withoutProgram = (output: string, lists: boolean) => {
  const listed = lists ? /(?:^(?:\/|[A-Za-z]:[\\/])[^\n]*\n)+$(?![^])/mu.exec(output) : null;
  if (listed === null) return { text: output, program: new Set<string>() };
  return {
    text: output.slice(0, listed.index),
    program: new Set(listed[0].trimEnd().split("\n")),
  };
};

const run = async (step: Step): Promise<Printed> => {
  const moment = await fileClock(place);
  return new Promise((resolve) => {
    const began = performance.now();
    const child = spawn(step.command, [...step.args], { stdio: ["ignore", "pipe", "pipe"] });
    running.add(child);
    const stdout: Array<Buffer> = [];
    const stderr: Array<Buffer> = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", (error) => stderr.push(Buffer.from(`${error.message}\n`)));
    child.on("close", (exit, signal) => {
      running.delete(child);
      const code = exit === 0 ? 0 : 1;
      const seconds = ((performance.now() - began) / 1000).toFixed(1);
      const status = code === 0 ? "ok" : `failed (${signal ?? `exit ${exit}`})`;
      const lists = step.args.includes("--listFiles");
      const { text, program } = withoutProgram(Buffer.concat(stdout).toString(), lists);
      const streams = [text, Buffer.concat(stderr).toString()];
      report(step.name, `${status} in ${seconds}s`, streams, code);
      resolve({ name: step.name, code, started: moment, streams, program });
    });
  });
};

// external: projects typecheck in parallel and several need the same step (one bun install for packages/apps-next and test-apps), so each step runs once and every project that needs it awaits that one run.
const prepared = new Map<Step, Promise<Result>>();
const prepare = (step: Step): Promise<Result> => {
  const known = prepared.get(step);
  if (known !== undefined) return known;
  const started = (async (): Promise<Result> => {
    if (step.mustFinishFirst !== undefined) {
      const before = await prepare(step.mustFinishFirst);
      if (before.code !== 0) return { name: step.name, code: before.code };
    }
    return run(step);
  })();
  prepared.set(step, started);
  return started;
};

const look = lookIn(place);

const reused = async (project: Project, name: string): Promise<boolean> => {
  if (!reuse) return false;
  const kept = await recordedHere(place, typecheckStep(project), look);
  if (kept === undefined) return false;
  report(name, "ok, nothing it reads changed since it was last checked", [kept.text], 0);
  return true;
};

const keep = async (project: Project, from: Moment, done: Printed) => {
  const { typecheckReads } = await import("../ci/src/implementation/reuse/typecheck-reads.ts");
  const reads = await typecheckReads(place.root, project, done.program);
  const kept =
    typeof reads === "string"
      ? reads
      : await recordResult(
          place,
          {
            step: typecheckStep(project).id,
            started: { ...started, ...from },
            reads,
            outputs: { kind: "none" },
            made: new Map(),
            text: done.streams.join(""),
          },
          look,
        );
  if (typeof kept === "string") console.log(`${done.name} is not kept for reuse: ${kept}.`);
};

const typecheck = async (project: Project): Promise<Result> => {
  const name = `tsc-rs -p ${project.path}`;
  if (!project.needsFirst && (await reused(project, name))) return { name, code: 0 };
  let copied: Moment | undefined;
  if (project.needs) {
    const before = await prepare(project.needs);
    if (before.code !== 0) return { name, code: before.code };
    if (stoppedBy) return { name, code: 1 };
    copied = before.started;
  }
  if (project.needsFirst && (await reused(project, name))) return { name, code: 0 };
  if (reuse) await forgetResult(place, typecheckStep(project).id);
  const done = await run({
    name,
    command: "tsc-rs",
    args: ["--noEmit", ...(reuse ? ["--listFiles"] : []), "-p", project.path],
  });
  const from = project.copied === undefined ? done.started : copied;
  if (reuse && done.code === 0 && !stoppedBy && from !== undefined)
    await keep(project, from, done).catch((error: unknown) => {
      console.log(`${name} is not kept for reuse: ${String(error)}`);
    });
  return done;
};

const begun = performance.now();
const queue = [...projects];
const results: Array<Result> = [];
await Promise.all(
  Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    for (let project = queue.shift(); project && !stoppedBy; project = queue.shift()) {
      results.push(await typecheck(project));
    }
  }),
);

printWarnings();

const failed = results.filter((result) => result.code !== 0);
const total = ((performance.now() - begun) / 1000).toFixed(1);
console.log(
  `\nTypechecked ${results.length} of ${projects.length} projects in ${total}s, ${concurrency} at a time.` +
    (failed.length ? ` Failed: ${failed.map((result) => result.name).join(", ")}.` : "") +
    (stoppedBy ? ` Stopped by ${stoppedBy}.` : ""),
);
process.exitCode = stoppedBy
  ? 128 + constants.signals[stoppedBy]
  : failed.length || results.length !== projects.length
    ? 1
    : 0;
