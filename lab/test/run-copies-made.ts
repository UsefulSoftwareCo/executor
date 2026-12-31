import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Effect, Schema } from "effect";
import {
  clearRunCopies,
  containersReach,
  folderOf,
  isElsewhere,
  makeRunCopy,
  placeOf,
  processesUsing,
  recordFile,
  recordRun,
  thisRun,
  type Run,
} from "../src/implementation/run-copies.ts";

const child = fileURLToPath(new URL("./run-copies-child.ts", import.meta.url));
const workers = new Map<string, string>();
const mounted = new Set<string>();
const mountedLate = new Map<string, string>();
const inUse = (directory: string) => {
  const copy = placeOf(directory);
  const late = directory === copy ? undefined : mountedLate.get(copy);
  if (containersReach([...mounted, ...(late === undefined ? [] : [late])], directory)) return true;
  const pid = workers.get(copy);
  return process.platform === "linux"
    ? processesUsing([...workers.values()], basename(copy)).length > 0
    : pid !== undefined;
};
export const clear = (directory: string) =>
  Effect.promise(() =>
    clearRunCopies(directory, { rest: () => Promise.resolve(), inUse, skips: () => false }),
  );
export const clearAsIfIn = (elsewhere: string, directory: string) =>
  Effect.promise(() =>
    clearRunCopies(directory, {
      rest: () => Promise.resolve(),
      inUse,
      skips: () => isElsewhere(elsewhere),
    }),
  );
export const isGivenUp = (copy: string) =>
  Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ givenUp: Schema.Boolean })))(
    readFileSync(join(copy, recordFile), "utf8"),
  ).givenUp;
export const leaveLock = (directory: string, by: "a killed run" | "a live run") => {
  mkdirSync(folderOf(directory), { recursive: true, mode: 0o700 });
  const lock = join(folderOf(directory), "clearing.json");
  const run = thisRun(lock);
  writeFileSync(lock, JSON.stringify(by === "a live run" ? run : { ...run, ...over }));
};
const over = { started: "1" };
export const stateOf = (copy: string) => {
  if (existsSync(copy)) return "in its place";
  return existsSync(`${copy}.being-removed`) ? "half removed" : "gone";
};
const namesIn = (directory: string) => readdirSync(directory);
export const copyBesideAClosedFolder = (directory: string) => {
  mkdirSync(folderOf(directory), { mode: 0o500 });
  return makeRunCopy("break-a-test.its-break-", directory);
};
export const mountInAContainer = (folder: string) =>
  Effect.acquireRelease(
    Effect.sync(() => mounted.add(folder)),
    () => Effect.sync(() => mounted.delete(folder)),
  );
export const makeCheckout = (directory: string) => mkdirSync(join(directory, ".git"));
export const copiesIn = (directory: string) =>
  namesIn(folderOf(directory)).filter((name) => name !== "clearing.json");

export const temporaryFolder = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(join(tmpdir(), "run-copies-"))),
  (directory) => Effect.sync(() => rmSync(directory, { recursive: true, force: true })),
);

export const ended = async (run: ChildProcess) => {
  if (run.exitCode === null && run.signalCode === null) await once(run, "exit");
};
export const startRun = (directory: string) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const run = spawn(process.execPath, [child], {
        env: { ...process.env, TMPDIR: directory, LAB_BREAK_TEST: "none" },
        stdio: ["pipe", "pipe", "inherit"],
      });
      const [printed] = await Promise.race([
        once(run.stdout, "data"),
        once(run, "exit").then(() => ["the run ended before it made its copy"]),
      ]);
      return { run, copy: String(printed).trim() };
    }),
    ({ run }) =>
      Effect.promise(() => {
        run.kill("SIGKILL");
        return ended(run);
      }),
  );

const copyOf = (directory: string, run: Partial<Run> = {}) => {
  const copy = makeRunCopy("break-a-test.its-break-", directory);
  mkdirSync(join(copy, "node_modules", "a-package"), { recursive: true });
  writeFileSync(join(copy, "node_modules", "a-package", "index.js"), "");
  symlinkSync(directory, join(copy, "node_modules", "a-link"));
  recordRun({ ...thisRun(copy), ...run }, copy);
  return copy;
};
const toBeRemoved = (copy: string) => {
  renameSync(copy, `${copy}.being-removed`);
  return `${copy}.being-removed`;
};
const changed = (copy: string, change: (copy: string) => void) => {
  change(copy);
  return copy;
};

export const copies = {
  "its run was killed": {
    make: (directory: string) =>
      Effect.gen(function* () {
        const { run, copy } = yield* startRun(directory);
        run.kill("SIGKILL");
        yield* Effect.promise(() => ended(run));
        return copy;
      }),
    stays: false,
  },
  "its run still goes": {
    make: (directory: string) => Effect.map(startRun(directory), ({ copy }) => copy),
    stays: true,
  },
  "this process has the id of its run": {
    make: (directory: string) => Effect.sync(() => copyOf(directory, over)),
    stays: false,
  },
  "the machine has started again since": {
    make: (directory: string) => Effect.sync(() => copyOf(directory, { boot: "another start" })),
    stays: process.platform !== "linux",
  },
  "another machine made it": {
    make: (directory: string) =>
      Effect.sync(() => copyOf(directory, { ...over, host: "another machine" })),
    stays: true,
  },
  "another machine of the same name made it": {
    make: (directory: string) =>
      Effect.sync(() => copyOf(directory, { boot: "another start", machine: "another machine" })),
    stays: true,
  },
  "another container made it": {
    make: (directory: string) =>
      Effect.sync(() => copyOf(directory, { boot: "another start", processes: "pid:[1]" })),
    stays: true,
  },
  "another user's run made it": {
    make: (directory: string) => Effect.sync(() => copyOf(directory, { ...over, user: 1 })),
    stays: true,
  },
  "its run is over, but a process works in it": {
    make: (directory: string) =>
      Effect.gen(function* () {
        const copy = copyOf(directory, over);
        yield* Effect.acquireRelease(
          Effect.promise(async () => {
            const program = 'console.log("here"); process.stdin.resume()';
            const run = spawn(process.execPath, ["-e", program], {
              cwd: copy,
              stdio: ["pipe", "pipe", "inherit"],
            });
            await once(run.stdout, "data");
            workers.set(copy, String(run.pid));
            return run;
          }),
          (run) =>
            Effect.promise(() => {
              workers.delete(copy);
              run.kill("SIGKILL");
              return ended(run);
            }),
        );
        return copy;
      }),
    stays: true,
  },
  "its run is over, but a container has it mounted": {
    make: (directory: string) =>
      Effect.sync(() => copyOf(directory, over)).pipe(Effect.tap(mountInAContainer)),
    stays: true,
  },
  "its run is over, but a container has a link into it mounted": {
    make: (directory: string) =>
      Effect.gen(function* () {
        const copy = copyOf(directory, over);
        const current = join(directory, "current");
        symlinkSync(join(copy, "node_modules"), current);
        yield* mountInAContainer(current);
        return copy;
      }),
    stays: true,
  },
  "its run is over, but a container mounts a link to it just before it goes": {
    make: (directory: string) =>
      Effect.sync(() => {
        const copy = copyOf(directory, over);
        const late = join(directory, "late");
        symlinkSync(copy, late);
        mountedLate.set(copy, late);
        return copy;
      }),
    stays: true,
  },
  "its run is over, and a container has a folder of a similar name mounted": {
    make: (directory: string) =>
      Effect.sync(() => copyOf(directory, over)).pipe(
        Effect.tap(() => mountInAContainer(directory.slice(0, -1))),
      ),
    stays: false,
  },
  "its run gave it up": {
    make: (directory: string) => Effect.sync(() => copyOf(directory, { givenUp: true })),
    stays: false,
  },
  "nobody knows when its run started": {
    make: (directory: string) => Effect.sync(() => copyOf(directory, { started: "unknown" })),
    stays: true,
  },
  "it has no record": {
    make: (directory: string) =>
      Effect.sync(() => changed(copyOf(directory), (copy) => rmSync(join(copy, recordFile)))),
    stays: true,
  },
  "its record cannot be read": {
    make: (directory: string) =>
      Effect.sync(() =>
        changed(copyOf(directory), (copy) => writeFileSync(join(copy, recordFile), "{")),
      ),
    stays: true,
  },
  "its record names another folder": {
    make: (directory: string) =>
      Effect.sync(() => copyOf(directory, { ...over, directory: join(directory, "elsewhere") })),
    stays: true,
  },
  "somebody wants to keep it": {
    make: (directory: string) =>
      Effect.sync(() =>
        changed(copyOf(directory, over), (copy) => writeFileSync(join(copy, "KEEP"), "")),
      ),
    stays: true,
  },
  "it is a checkout": {
    make: (directory: string) =>
      Effect.sync(() => changed(copyOf(directory, over), (copy) => mkdirSync(join(copy, ".git")))),
    stays: true,
  },
  "it is a link to a copy elsewhere": {
    make: (directory: string) =>
      Effect.sync(() => {
        const elsewhere = join(directory, "elsewhere");
        const link = `${copyOf(directory, over)}-link`;
        mkdirSync(elsewhere);
        symlinkSync(copyOf(elsewhere, { ...over, directory: link }), link);
        return link;
      }),
    stays: true,
  },
  "the place it would be taken aside to is taken": {
    make: (directory: string) =>
      Effect.sync(() =>
        changed(copyOf(directory, over), (copy) => mkdirSync(`${copy}.being-removed`)),
      ),
    stays: true,
  },
  "its clearing stopped halfway": {
    make: (directory: string) => Effect.sync(() => toBeRemoved(copyOf(directory, over))),
    stays: false,
  },
  "it is to be removed, but its run still goes": {
    make: (directory: string) => Effect.sync(() => toBeRemoved(copyOf(directory))),
    stays: true,
  },
  "it is to be removed, but has no record": {
    make: (directory: string) =>
      Effect.sync(() =>
        changed(toBeRemoved(copyOf(directory, over)), (copy) => rmSync(join(copy, recordFile))),
      ),
    stays: true,
  },
} as const;
