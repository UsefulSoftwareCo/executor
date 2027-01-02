import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { readdir, rm } from "node:fs/promises";
import { hostname, setPriority, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Option, Schema } from "effect";

const self = fileURLToPath(import.meta.url);
export const recordFile = ".made-by-a-run.json";
const keepFile = "KEEP";
const beingRemoved = ".being-removed";
const lockFile = "clearing.json";
const user = process.getuid?.() ?? -1;

const Run = Schema.Struct({
  directory: Schema.NonEmptyString,
  pid: Schema.Int,
  started: Schema.NonEmptyString,
  processes: Schema.String,
  boot: Schema.String,
  machine: Schema.String,
  host: Schema.NonEmptyString,
  user: Schema.Int,
  givenUp: Schema.Boolean,
});
export type Run = typeof Run.Type;

const read = (file: string) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
};
const link = (file: string) => {
  try {
    return readlinkSync(file);
  } catch {
    return "";
  }
};
const list = (directory: string) => {
  try {
    return readdirSync(directory);
  } catch {
    return [];
  }
};
const stat = (file: string) => {
  try {
    return lstatSync(file, { throwIfNoEntry: false });
  } catch {
    return undefined;
  }
};

const linux = process.platform === "linux";
const hasCode = (error: unknown, ...codes: ReadonlyArray<string>) =>
  error instanceof Error && "code" in error && codes.some((code) => code === error.code);
const hasStatus = (error: unknown, status: number) =>
  error instanceof Error && "status" in error && error.status === status;
const startOf = (pid: number): string | "over" | "unknown" => {
  try {
    if (linux) {
      const line = readFileSync(`/proc/${pid}/stat`, "utf8");
      return line.slice(line.lastIndexOf(")") + 2).split(" ")[19] ?? "unknown";
    }
    const args = ["-o", "lstart=", "-p", String(pid)];
    const env = { LC_ALL: "C", PATH: "/bin:/usr/bin" };
    const options = { encoding: "utf8", env, timeout: 10_000 } as const;
    return execFileSync("ps", args, options).trim() || "unknown";
  } catch (error) {
    const gone = linux ? hasCode(error, "ENOENT", "ESRCH") : hasStatus(error, 1);
    return gone ? "over" : "unknown";
  }
};
const here = () => ({
  processes: linux ? link("/proc/self/ns/pid") : "",
  boot: linux ? read("/proc/sys/kernel/random/boot_id").trim() : "",
  machine: linux ? read("/etc/machine-id").trim() : "",
  host: hostname(),
  user,
});

export const thisRun = (directory: string, givenUp = false): Run => {
  const started = startOf(process.pid);
  return {
    directory,
    pid: process.pid,
    started: started === "over" ? "unknown" : started,
    ...here(),
    givenUp,
  };
};
export const recordRun = (run: Run, directory = run.directory) => {
  const file = join(directory, recordFile);
  const written = `${file}.${process.pid}`;
  writeFileSync(written, JSON.stringify(run), { flag: "wx" });
  renameSync(written, file);
};

export const folderOf = (within: string) => join(within, `executor-copies-${user}`);
const isPrivate = (folder: string) => {
  const info = stat(folder);
  return info?.isDirectory() === true && info.uid === user && (info.mode & 0o077) === 0;
};

export const makeRunCopy = (prefix: string, within = tmpdir()) => {
  const folder = folderOf(within);
  let directory: string | undefined;
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    if (isPrivate(folder)) {
      directory = mkdtempSync(join(folder, prefix));
      recordRun(thisRun(directory));
    }
  } catch {
    return directory ?? mkdtempSync(join(within, prefix));
  }
  return directory ?? mkdtempSync(join(within, prefix));
};

export const removeRunCopy = async (directory: string) => {
  const names = stat(directory)?.isDirectory() === true ? await readdir(directory) : [];
  for (const name of names)
    if (name !== recordFile) await rm(join(directory, name), { recursive: true, force: true });
  await rm(directory, { recursive: true, force: true });
};

const decodeRun = Schema.decodeUnknownOption(Schema.fromJsonString(Run));
const recordIn = (file: string) =>
  stat(file)?.isFile() === true ? Option.getOrUndefined(decodeRun(read(file))) : undefined;

const isOver = (run: Run) => {
  const now = here();
  if (run.host !== now.host || run.user !== now.user) return false;
  if (run.processes !== now.processes || run.machine !== now.machine) return false;
  if (linux && (run.boot === "" || now.boot === "")) return false;
  if (run.boot !== now.boot) return run.machine !== "";
  if (run.givenUp) return true;
  const started = startOf(run.pid);
  return run.started !== "unknown" && started !== "unknown" && started !== run.started;
};

export const isElsewhere = (real: string) =>
  /^\/(?:(?:private\/)?var\/tmp|mnt|media|Volumes)(?:\/|$)/u.test(real);
const mayClear = (within: string, skips: (real: string) => boolean) => {
  if (!isPrivate(folderOf(within))) return false;
  try {
    const real = realpathSync(within);
    if (skips(real)) return false;
    for (let at = real; ; at = dirname(at)) {
      if (stat(join(at, ".git")) !== undefined) return false;
      if (at === dirname(at)) return true;
    }
  } catch {
    return false;
  }
};

export const placeOf = (directory: string) =>
  directory.endsWith(beingRemoved) ? directory.slice(0, -beingRemoved.length) : directory;
const recordOfLeftCopy = (directory: string) => {
  const info = stat(directory);
  if (info?.isDirectory() !== true || info.uid !== user) return undefined;
  if ([keepFile, ".git"].some((name) => stat(join(directory, name)) !== undefined))
    return undefined;
  const run = recordIn(join(directory, recordFile));
  return run?.directory === placeOf(directory) && isOver(run) ? run : undefined;
};

type Rest = (workedMs: number) => Promise<unknown>;
const asLongAsItWorked: Rest = (workedMs) => pause(Math.min(workedMs, 5_000));
const everyFew = (rest: Rest) => {
  let since = performance.now();
  let done = 0;
  return async () => {
    if (++done % 200 !== 0) return false;
    await rest(performance.now() - since);
    since = performance.now();
    return true;
  };
};

const linesFrom = (command: string, ...options: ReadonlyArray<string>) =>
  execFileSync(command, options, {
    encoding: "utf8",
    maxBuffer: 2 ** 30,
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 10_000,
  })
    .split("\n")
    .filter((line) => line !== "");
const pathsIn = Schema.decodeUnknownSync(Schema.Array(Schema.fromJsonString(Schema.String)));
const containerMounts = () => {
  try {
    const containers = linesFrom("docker", "ps", "-aq", "--no-trunc");
    const volumes = linesFrom("docker", "volume", "ls", "-q");
    const sources = "{{range .Mounts}}{{json .Source}}{{println}}{{end}}";
    const device = '{{json (index .Options "device")}}';
    return pathsIn([
      ...(containers.length === 0
        ? []
        : linesFrom("docker", "container", "inspect", "--format", sources, ...containers)),
      ...(volumes.length === 0
        ? []
        : linesFrom("docker", "volume", "inspect", "--format", device, ...volumes)),
    ]);
  } catch (error) {
    return hasCode(error, "ENOENT") ? [] : undefined;
  }
};
const realOf = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return link(path) || path;
  }
};
export const containersReach = (mounts: ReadonlyArray<string>, directory: string) => {
  const name = basename(placeOf(directory));
  if (mounts.some((mount) => mount.includes(name))) return true;
  const places = [directory, placeOf(directory), realOf(directory)];
  return mounts
    .filter((mount) => mount.startsWith("/"))
    .flatMap((mount) => [mount, mount.replace(/^\/host_mnt(?=\/)/u, "")])
    .flatMap((mount) => [mount, realOf(mount)])
    .some(
      (mount) =>
        mount.includes(name) ||
        places.some((place) => join(place, "/").startsWith(join(mount, "/"))),
    );
};
const openFiles = () => {
  try {
    return execFileSync("lsof", ["-w", "-n", "-P", "-u", String(user), "-Fn"], {
      encoding: "utf8",
      maxBuffer: 2 ** 30,
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 60_000,
    });
  } catch {
    return undefined;
  }
};
const mountedFolders = () => {
  try {
    return linux
      ? readFileSync("/proc/self/mountinfo", "utf8")
      : execFileSync("mount", { encoding: "utf8", timeout: 10_000 });
  } catch {
    return undefined;
  }
};
export const processesUsing = (pids: ReadonlyArray<string>, name: string) => {
  const seen = new Set<string>();
  return pids.filter((pid) => {
    const at = `/proc/${pid}`;
    const files = [
      link(`${at}/cwd`),
      link(`${at}/exe`),
      link(`${at}/root`),
      read(`${at}/cmdline`),
      read(`${at}/maps`),
    ];
    if (files.some((file) => file.includes(name))) return true;
    if (list(`${at}/fd`).some((open) => link(`${at}/fd/${open}`).includes(name))) return true;
    const mounts = link(`${at}/ns/mnt`) || read(`${at}/cgroup`);
    if (seen.has(mounts)) return false;
    seen.add(mounts);
    return read(`${at}/mountinfo`).includes(name);
  });
};
const isInUse = (directory: string) => {
  const name = basename(placeOf(directory));
  const mounts = containerMounts();
  if (mounts === undefined || containersReach(mounts, directory)) return true;
  for (const look of [mountedFolders, ...(linux ? [] : [openFiles])]) {
    const found = look();
    if (found === undefined || found.includes(name)) return true;
  }
  if (!linux) return false;
  const pids = list("/proc").filter((pid) => /^\d+$/u.test(pid) && Number(pid) !== process.pid);
  return pids.length === 0 || processesUsing(pids, name).length > 0;
};

const removeGently = async (directory: string, found: { dev: number; ino: number }, rest: Rest) => {
  const { dev } = found;
  const open: Array<{ readonly at: string; readonly ino: number }> = [];
  const isStillOurs = () =>
    recordOfLeftCopy(directory) !== undefined &&
    mountedFolders()?.includes(basename(placeOf(directory))) === false &&
    open.every(({ at, ino }) => {
      const info = stat(at);
      return info?.isDirectory() === true && info.ino === ino && info.dev === dev;
    });
  open.push({ at: directory, ino: found.ino });
  if (!isStillOurs()) throw new Error(`${directory} is not the copy that was found`);
  open.pop();
  const step = everyFew(rest);
  const remove = async (at: string): Promise<void> => {
    const info = lstatSync(at);
    if (!info.isDirectory() || info.dev !== dev) throw new Error(`${at} is not part of the copy`);
    open.push({ at, ino: info.ino });
    chmodSync(at, 0o700);
    for (const name of readdirSync(at)) {
      if (at === directory && name === recordFile) continue;
      const file = join(at, name);
      if (lstatSync(file).isDirectory()) await remove(file);
      else unlinkSync(file);
      if ((await step()) && !isStillOurs()) throw new Error(`${directory} is in use again`);
    }
    open.pop();
    if (at === directory) unlinkSync(join(at, recordFile));
    rmdirSync(at);
  };
  await remove(directory);
};

const holdClearing = (folder: string) => {
  const lock = join(folder, lockFile);
  const me = thisRun(lock);
  if (me.started === "unknown") return undefined;
  const mine = JSON.stringify(me);
  const written = `${lock}.${process.pid}`;
  const take = () => {
    try {
      linkSync(written, lock);
      return true;
    } catch {
      return false;
    }
  };
  try {
    writeFileSync(written, mine, { flag: "wx" });
    if (!take()) {
      const run = recordIn(lock);
      if (run?.directory !== lock || !isOver(run)) return undefined;
      const taken = `${written}.old`;
      renameSync(lock, taken);
      const old = recordIn(taken);
      if (old === undefined || !isOver(old)) {
        renameSync(taken, lock);
        return undefined;
      }
      unlinkSync(taken);
      if (!take()) return undefined;
    }
  } catch {
    return undefined;
  } finally {
    rmSync(written, { force: true });
  }
  return () => {
    if (read(lock) === mine) unlinkSync(lock);
  };
};

export const clearRunCopies = async (
  within: string,
  options: {
    readonly rest?: Rest;
    readonly inUse?: (directory: string) => boolean;
    readonly skips?: (real: string) => boolean;
  } = {},
) => {
  const { rest = asLongAsItWorked, inUse = isInUse, skips = isElsewhere } = options;
  if (!mayClear(within, skips)) return;
  const folder = folderOf(within);
  const release = holdClearing(folder);
  if (release === undefined) return;
  try {
    for (const directory of list(folder).map((name) => join(folder, name))) {
      if (recordOfLeftCopy(directory) === undefined) continue;
      try {
        const found = lstatSync(directory);
        if (inUse(directory) || recordOfLeftCopy(directory) === undefined) continue;
        const aside = `${placeOf(directory)}${beingRemoved}`;
        if (aside !== directory) {
          if (stat(aside) !== undefined) continue;
          renameSync(directory, aside);
          if (inUse(aside)) {
            renameSync(aside, directory);
            continue;
          }
        }
        await removeGently(aside, found, rest);
      } catch {
        continue;
      }
    }
  } finally {
    release();
  }
};

export const startClearing = () => {
  if (process.env.LAB_BREAK_TEST !== undefined) return;
  try {
    const clearer = spawn(process.execPath, [self, tmpdir()], {
      cwd: "/",
      detached: true,
      stdio: "ignore",
    });
    clearer.on("error", () => {});
    clearer.unref();
  } catch {
    return;
  }
};

export const leaveToClearing = (directory: string) => {
  try {
    recordRun(thisRun(directory, true));
  } catch {
    return;
  }
  startClearing();
};

if (process.argv[1] === self) {
  setPriority(19);
  try {
    execFileSync("ionice", ["-c", "3", "-p", String(process.pid)], {
      stdio: "ignore",
      timeout: 10_000,
    });
  } catch {
    process.exitCode = 0;
  }
  await clearRunCopies(process.argv[2] ?? tmpdir());
}
