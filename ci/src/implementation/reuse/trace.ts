import childProcess from "node:child_process";
import fs from "node:fs";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import workerThreads from "node:worker_threads";

export type Trace = {
  readonly files: Set<string>;
  readonly absent: Set<string>;
  readonly directories: Set<string>;
  readonly settings: Set<string>;
  readonly programs: Set<string>;
  readonly written: Set<string>;
  readonly stop: () => void;
};

const nameOf = (value: unknown): string | undefined => {
  if (typeof value === "string") return value;
  if (value instanceof URL && value.protocol === "file:") return fileURLToPath(value);
  if (Buffer.isBuffer(value)) return value.toString();
  return undefined;
};

const pathOf = (value: unknown): string | undefined => {
  const name = nameOf(value);
  return name === undefined ? undefined : resolve(name);
};

const writes = (flags: unknown) =>
  typeof flags === "string"
    ? /[wax+]/u.test(flags)
    : typeof flags === "number" && (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR)) !== 0;

const flagsOf = (options: unknown) =>
  typeof options === "object" && options !== null && "flags" in options ? options.flags : options;

type Callable = (...args: ReadonlyArray<unknown>) => unknown;

export const startTrace = (): Trace => {
  const files = new Set<string>();
  const absent = new Set<string>();
  const directories = new Set<string>();
  const programs = new Set<string>();
  const written = new Set<string>();
  const settings = new Set<string>();
  let on = true;
  let starting = false;
  const seen = (path: string | undefined) => {
    if (!on || path === undefined || files.has(path)) return;
    const found = fs.lstatSync(path, { throwIfNoEntry: false });
    if (found === undefined) absent.add(path);
    else if (!found.isDirectory()) files.add(path);
  };
  const watch = (
    owner: object,
    name: string,
    path: (args: ReadonlyArray<unknown>) => string | undefined,
  ) => {
    const original: unknown = Reflect.get(owner, name);
    if (typeof original !== "function") throw new Error(`node:fs has no ${name}`);
    const run = original as Callable;
    const watched = function (this: unknown, ...args: ReadonlyArray<unknown>) {
      seen(path(args));
      if (owner !== childProcess) return Reflect.apply(run, this, args);
      starting = true;
      try {
        return Reflect.apply(run, this, args);
      } finally {
        starting = false;
      }
    };
    Object.defineProperties(watched, Object.getOwnPropertyDescriptors(original));
    Reflect.set(owner, name, watched);
  };
  const first = (args: ReadonlyArray<unknown>) => pathOf(args[0]);
  const opened = (args: ReadonlyArray<unknown>) =>
    writes(typeof args[1] === "function" ? undefined : flagsOf(args[1]))
      ? undefined
      : pathOf(args[0]);
  for (const name of ["readFile", "readFileSync", "copyFile", "copyFileSync", "createReadStream"])
    watch(fs, name, first);
  for (const name of ["open", "openSync"]) watch(fs, name, opened);
  for (const name of ["readFile", "copyFile"]) watch(fs.promises, name, first);
  watch(fs.promises, "open", opened);
  const wrote = (position: number) => (args: ReadonlyArray<unknown>) => {
    const path = pathOf(args[position]);
    if (on && path !== undefined) written.add(path);
    return undefined;
  };
  const openedToWrite = (args: ReadonlyArray<unknown>) =>
    writes(flagsOf(args[1])) ? wrote(0)(args) : undefined;
  for (const name of ["writeFile", "appendFile"]) {
    watch(fs, name, wrote(0));
    watch(fs, `${name}Sync`, wrote(0));
    watch(fs.promises, name, wrote(0));
  }
  for (const name of ["rename", "copyFile", "cp"]) {
    watch(fs, name, wrote(1));
    watch(fs, `${name}Sync`, wrote(1));
    watch(fs.promises, name, wrote(1));
  }
  watch(fs, "createWriteStream", wrote(0));
  for (const name of ["open", "openSync"]) watch(fs, name, openedToWrite);
  watch(fs.promises, "open", openedToWrite);
  const listed = (args: ReadonlyArray<unknown>) => {
    const path = pathOf(args[0]);
    if (on && path !== undefined) directories.add(path);
    return undefined;
  };
  for (const name of ["readdir", "readdirSync", "opendir", "opendirSync"]) watch(fs, name, listed);
  for (const name of ["readdir", "opendir"]) watch(fs.promises, name, listed);
  const started = (args: ReadonlyArray<unknown>) => {
    const program = nameOf(args[0]);
    if (program !== undefined && isAbsolute(program)) return program;
    if (on) programs.add(program ?? "a program");
    return undefined;
  };
  for (const name of ["spawn", "spawnSync", "execFile", "execFileSync", "fork"])
    watch(childProcess, name, started);
  for (const name of ["exec", "execSync"])
    watch(childProcess, name, (args) => {
      if (on) programs.add(String(args[0]));
      return undefined;
    });
  workerThreads.Worker = new Proxy(workerThreads.Worker, {
    construct: (target, args, self) => {
      if (on) programs.add("a worker thread");
      return Reflect.construct(target, args, self);
    },
  });
  syncBuiltinESMExports();
  registerHooks({
    load: (url, context, next) => {
      if (url.startsWith("file:")) seen(fileURLToPath(url));
      return next(url, context);
    },
  });
  const real = process.env;
  process.env = new Proxy(real, {
    get: (target, name) => {
      if (on && !starting && typeof name === "string") settings.add(name);
      return Reflect.get(target, name);
    },
  });
  return {
    files,
    absent,
    directories,
    settings,
    programs,
    written,
    stop: () => {
      on = false;
      process.env = real;
    },
  };
};
