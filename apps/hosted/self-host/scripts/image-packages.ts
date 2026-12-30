import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Workspace = {
  readonly name?: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
};
type Entry = readonly [string, ...ReadonlyArray<unknown>];
type Lock = {
  readonly workspaces: Readonly<Record<string, Workspace>>;
  readonly packages: Readonly<Record<string, Entry>>;
};

const dependencyKinds = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;

export const parseLock = (text: string): Lock =>
  JSON.parse(text.replace(/,(\s*[}\]])/gu, "$1")) as Lock;

export const imageInstallFilters = (dockerfile: string): ReadonlyArray<string> => {
  const line = dockerfile
    .split("\n")
    .find((candidate) => /^RUN bun install --frozen-lockfile .*--filter /u.test(candidate));
  if (line === undefined)
    throw new Error("The Dockerfile has no `RUN bun install ... --filter` step");
  return [...line.matchAll(/--filter (\S+)/gu)].map((match) => match[1]!);
};

const nameOf = (ident: string) => ident.slice(0, ident.lastIndexOf("@"));

export const packagesForInstall = (
  lock: Lock,
  filters: ReadonlyArray<string>,
): ReadonlySet<string> => {
  const workspaces = new Map(
    Object.values(lock.workspaces).flatMap((workspace) =>
      workspace.name === undefined ? [] : [[workspace.name, workspace] as const],
    ),
  );
  const byKeyName = new Map<string, Array<Entry>>();
  for (const [key, entry] of Object.entries(lock.packages)) {
    const name = key
      .split("/")
      .slice(key.startsWith("@") || key.includes("/@") ? -2 : -1)
      .join("/");
    const last = key.lastIndexOf("/@") >= 0 ? key.slice(key.lastIndexOf("/@") + 1) : name;
    for (const keyName of new Set([name, last]))
      byKeyName.set(keyName, [...(byKeyName.get(keyName) ?? []), entry]);
  }
  const seenWorkspaces = new Set<string>();
  const seenNames = new Set<string>();
  const names = new Set<string>();
  const pending: Array<string> = [];
  const visitWorkspace = (name: string) => {
    const workspace = workspaces.get(name);
    if (workspace === undefined) throw new Error(`bun.lock names no workspace ${name}`);
    if (seenWorkspaces.has(name)) return;
    seenWorkspaces.add(name);
    for (const kind of dependencyKinds)
      for (const [dependency, spec] of Object.entries(workspace[kind] ?? {}))
        if (spec.startsWith("workspace:")) visitWorkspace(dependency);
        else pending.push(dependency);
  };
  for (const filter of filters) visitWorkspace(filter);
  while (pending.length > 0) {
    const dependency = pending.pop()!;
    if (seenNames.has(dependency)) continue;
    seenNames.add(dependency);
    if (workspaces.has(dependency)) {
      visitWorkspace(dependency);
      continue;
    }
    for (const entry of byKeyName.get(dependency) ?? []) {
      if (entry[0].includes("@workspace:")) continue;
      names.add(nameOf(entry[0]));
      const meta = entry.find(
        (part, index) => index > 0 && typeof part === "object" && part !== null,
      ) as Workspace | undefined;
      for (const kind of dependencyKinds)
        for (const next of Object.keys(meta?.[kind] ?? {})) pending.push(next);
    }
  }
  return names;
};

const cacheEntries = (cache: string): ReadonlyArray<string> =>
  readdirSync(cache, { withFileTypes: true }).flatMap((entry) =>
    entry.name.startsWith("@") && entry.isDirectory() && !entry.name.includes("@@@")
      ? readdirSync(join(cache, entry.name)).map((inner) => `${entry.name}/${inner}`)
      : [entry.name],
  );

export const cacheEntriesFor = (
  entries: ReadonlyArray<string>,
  names: ReadonlySet<string>,
): ReadonlyArray<string> =>
  entries.filter((entry) => {
    const at = entry.indexOf("@@@");
    return at > 0 && names.has(nameOf(entry.slice(0, at)));
  });

export const imagePackagesFor = (checkout: string) =>
  packagesForInstall(
    parseLock(readFileSync(join(checkout, "bun.lock"), "utf8")),
    imageInstallFilters(readFileSync(join(checkout, "apps/hosted/self-host/Dockerfile"), "utf8")),
  );

const linkInto = (from: string, entries: ReadonlyArray<string>, to: string) => {
  mkdirSync(to, { recursive: true });
  for (const entry of entries) {
    if (entry.includes("/"))
      mkdirSync(join(to, entry.slice(0, entry.indexOf("/"))), { recursive: true });
    const linked = spawnSync("cp", ["-al", join(from, entry), join(to, entry)], {
      encoding: "utf8",
    });
    if (linked.status !== 0) throw new Error(`cp -al ${entry}: ${linked.stderr.trim()}`);
  }
};

export const linkImagePackages = (checkout: string, cache: string) => {
  const names = imagePackagesFor(checkout);
  const entries = cacheEntriesFor(cacheEntries(cache), names);
  const key = createHash("sha256")
    .update(`${cache}\0${[...entries].toSorted().join("\n")}`)
    .digest("hex")
    .slice(0, 16);
  const to = join(tmpdir(), `executor-image-packages-${key}`);
  if (existsSync(to)) return { directory: to, entries: entries.length, names: names.size };
  const partial = `${to}.partial-${process.pid}`;
  rmSync(partial, { recursive: true, force: true });
  linkInto(cache, entries, partial);
  try {
    renameSync(partial, to);
  } catch (error) {
    rmSync(partial, { recursive: true, force: true });
    if (!existsSync(to)) throw error;
  }
  return { directory: to, entries: entries.length, names: names.size };
};

if (import.meta.main) {
  const [checkout, cache] = process.argv.slice(2);
  if (checkout === undefined || cache === undefined) {
    process.stderr.write(
      "Usage: node apps/hosted/self-host/scripts/image-packages.ts <checkout> <Bun's package cache>\n  Links the cache entries the image's install reads into one directory and prints it.\n",
    );
    process.exit(2);
  }
  const linked = linkImagePackages(checkout, cache);
  process.stdout.write(
    `image packages: ${linked.entries} cache entries for ${linked.names} locked package names in ${linked.directory}\n`,
  );
}
