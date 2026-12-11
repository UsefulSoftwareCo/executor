import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, rmdir } from "node:fs/promises";
import { dirname, join } from "node:path";

const filesUnder = async (directory: string, prefix = ""): Promise<Array<string>> => {
  const found: Array<string> = [];
  for (const entry of await readdir(join(directory, prefix), { withFileTypes: true })) {
    const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) found.push(...(await filesUnder(directory, relative)));
    else found.push(relative);
  }
  return found;
};

const directoriesUnder = async (directory: string, prefix = ""): Promise<Array<string>> => {
  const found: Array<string> = [];
  for (const entry of await readdir(join(directory, prefix), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    found.push(...(await directoriesUnder(directory, relative)), relative);
  }
  return found;
};

const kindOf = async (path: string): Promise<"absent" | "directory" | "file"> => {
  const found = await lstat(path).catch(() => undefined);
  return found === undefined ? "absent" : found.isDirectory() ? "directory" : "file";
};

const sameBytes = async (a: string, b: string) => {
  const [left, right] = await Promise.all([readFile(a), readFile(b)]);
  return left.equals(right);
};

const makeParents = async (target: string, relative: string, afterEach: () => Promise<void>) => {
  const parts = relative.split("/").slice(0, -1);
  for (let depth = 1; depth <= parts.length; depth += 1) {
    const directory = join(target, ...parts.slice(0, depth));
    const kind = await kindOf(directory);
    if (kind === "directory") continue;
    if (kind === "file") {
      await rm(directory);
      await afterEach();
    }
    await mkdir(directory);
    await afterEach();
  }
};

export const publishInto = async (
  built: string,
  target: string,
  options: { readonly afterEach?: () => Promise<void> } = {},
) => {
  const afterEach = options.afterEach ?? (async () => {});
  if ((await kindOf(target)) !== "directory") {
    await rm(target, { force: true });
    await mkdir(target, { recursive: true });
    await afterEach();
  }
  const files = await filesUnder(built);
  const kept = new Set(files);
  for (const relative of files) {
    const from = join(built, relative);
    const to = join(target, relative);
    await makeParents(target, relative, afterEach);
    const kind = await kindOf(to);
    if (kind === "file" && (await sameBytes(from, to))) continue;
    if (kind === "directory") {
      await rm(to, { recursive: true });
      await afterEach();
    }
    await rename(from, to);
    await afterEach();
  }
  for (const relative of await filesUnder(target)) {
    if (kept.has(relative)) continue;
    await rm(join(target, relative));
    await afterEach();
  }
  const needed = new Set(
    files.flatMap((file) =>
      file
        .split("/")
        .slice(0, -1)
        .map((_, index, parts) => parts.slice(0, index + 1).join("/")),
    ),
  );
  for (const relative of await directoriesUnder(target)) {
    if (needed.has(relative)) continue;
    await rmdir(join(target, relative));
    await afterEach();
  }
};

const scratchPrefix = ".apps-build-";

const running = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
};

export const scratchBeside = async (target: string) => {
  const parent = dirname(target);
  for (const entry of await readdir(parent)) {
    if (!entry.startsWith(scratchPrefix)) continue;
    const owner = Number(entry.slice(scratchPrefix.length).split("-")[0]);
    if (Number.isInteger(owner) && !running(owner))
      await rm(join(parent, entry), { recursive: true, force: true });
  }
  const scratch = await mkdtemp(join(parent, `${scratchPrefix}${process.pid}-`));
  return { built: scratch, remove: () => rm(scratch, { recursive: true, force: true }) };
};
