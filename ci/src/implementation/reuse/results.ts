import { createHash, randomUUID } from "node:crypto";
import {
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

type Digests = Readonly<Record<string, string>>;

export type Result = {
  readonly schema: string;
  readonly step: string;
  readonly settings: Digests;
  readonly inputs: Digests;
  readonly directories: Digests;
  readonly listings: Digests;
  readonly unlisted: ReadonlyArray<string>;
  readonly trees: Digests;
  readonly outputs: Digests;
  readonly text: string;
};

export type Outputs =
  | { readonly kind: "none" }
  | { readonly kind: "directory"; readonly path: string }
  | { readonly kind: "files"; readonly paths: ReadonlyArray<string> };

export type Known = { readonly id: string; readonly outputs: Outputs };

export type Place = {
  readonly root: string;
  readonly store: string;
};

export type Reads = {
  readonly files: Iterable<string>;
  readonly absent?: Iterable<string>;
  readonly directories?: Iterable<string>;
  readonly settings: Iterable<string>;
  readonly trees?: Iterable<string>;
  readonly derived?: ReadonlyArray<string>;
  readonly written?: Iterable<string>;
};

const batch = 64;
const keptPerStep = 8;
const clockStepMs = 25;
const unusedMs = 7 * 86_400_000;
const locale = Intl.DateTimeFormat().resolvedOptions().locale;
const here = fileURLToPath(new URL(".", import.meta.url));
const ownCode = createHash("sha256");
for (const file of [
  ...readdirSync(here).toSorted(),
  "../../../package.json",
  "../../../../scripts/reuse.ts",
  "../../../../scripts/typecheck.ts",
  "../../../../scripts/typecheck-projects.ts",
  "../../../../scripts/typecheck-report.ts",
])
  ownCode.update(readFileSync(join(here, file))).update("\0");
export const schema = `reuse ${ownCode.digest("hex").slice(0, 16)} node ${process.versions.node} ${process.platform} ${process.arch} ${locale}`;

const records = "packages/apps/.generated/reuse";

export const reuseStore = (env: NodeJS.ProcessEnv = process.env) =>
  env.EXECUTOR_REUSE_DIR ??
  join(env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "executor-next/reuse");

const portable = (path: string) => path.split(sep).join("/");
const sha256 = (content: string | Uint8Array) => createHash("sha256").update(content).digest("hex");
const nameOf = (step: string) => step.replaceAll(/[^\w-]+/gu, "-");
const recordFile = (place: Place, step: string) =>
  join(place.root, records, `${nameOf(step)}-manifest.json`);
const stepStore = (place: Place, step: string) => join(place.store, "results", nameOf(step));
const objectFile = (place: Place, digest: string) =>
  join(place.store, "files", digest.slice(0, 2), digest);

const inBatches = async <A, B>(items: ReadonlyArray<A>, run: (item: A) => Promise<B>) => {
  const done: Array<B> = [];
  for (let start = 0; start < items.length; start += batch)
    done.push(...(await Promise.all(items.slice(start, start + batch).map(run))));
  return done;
};

const isAbsent = (error: unknown) =>
  error instanceof Error &&
  "code" in error &&
  (error.code === "ENOENT" || error.code === "ENOTDIR");

const orAbsent = <A>(run: Promise<A>, absent: A): Promise<A> =>
  run.catch((error: unknown) => {
    if (isAbsent(error)) return absent;
    throw error;
  });

const digestOfFile = (path: string) => orAbsent(readFile(path).then(sha256), "missing");

const source = /\.(?:[cm]?[jt]sx?|json|css|md)$/u;
const typed = /\.[cm]?tsx?$/u;
const typedOrPlain = /\.[cm]?[jt]sx?$/u;
const generated = new Set(["dist", "target"]);

const digestOfDirectory = (path: string) =>
  orAbsent(
    (async () => {
      const inPackages = `${path}/`.includes("/node_modules/");
      const entries = await readdir(path, { withFileTypes: true });
      const names = await Promise.all(
        entries.map(async (entry) => {
          if (entry.isSymbolicLink())
            return `${entry.name} -> ${portable(await readlink(join(path, entry.name)))}`;
          if (entry.name.startsWith(".")) return "";
          if (entry.isDirectory())
            return !inPackages && generated.has(entry.name) ? "" : `${entry.name}/`;
          return inPackages || source.test(entry.name) ? entry.name : "";
        }),
      );
      return sha256(
        names
          .filter((name) => name !== "")
          .toSorted()
          .join("\n"),
      );
    })(),
    "missing",
  );

const digestOfListing = async (root: string, name: string, unlisted: ReadonlyArray<string>) =>
  orAbsent(
    readdir(join(root, name), { withFileTypes: true }).then((entries) =>
      sha256(
        entries
          .filter((entry) => {
            const path = name === "" ? entry.name : `${name}/${entry.name}`;
            return !unlisted.some((prefix) => path.startsWith(prefix));
          })
          .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
          .toSorted()
          .join("\n"),
      ),
    ),
    "missing",
  );

export type Tree = {
  readonly path: string;
  readonly withoutDist: "everywhere" | "on top" | "no";
  readonly javascript: boolean;
};

const withoutMark = { everywhere: "dist", "on top": "/dist", no: "" } as const;

export const treeName = ({ path, withoutDist, javascript }: Tree) =>
  `${path}#${withoutMark[withoutDist]}#${javascript ? "js" : ""}`;

type Walked = {
  readonly names: ReadonlyArray<string>;
  readonly directories: ReadonlyArray<string>;
};

const walk = async (tree: string, prefix = ""): Promise<Walked> => {
  const [top = "", without, kinds] = tree.split("#");
  const directory = join(top, prefix);
  const wanted = kinds === "js" ? typedOrPlain : typed;
  const entries = await orAbsent(readdir(directory, { withFileTypes: true }), []);
  const below = await Promise.all(
    entries.map(async (entry): Promise<Walked> => {
      const name = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      const skipped =
        entry.name.startsWith(".") ||
        entry.name === "node_modules" ||
        (entry.name === "dist" && without === "dist") ||
        (name === "dist" && without === "/dist");
      if (entry.isDirectory()) return skipped ? { names: [], directories: [] } : walk(tree, name);
      return { names: !skipped && wanted.test(entry.name) ? [name] : [], directories: [] };
    }),
  );
  return {
    names: below.flatMap(({ names }) => names),
    directories: [directory, ...below.flatMap(({ directories }) => directories)],
  };
};

const digestOfTree = async (tree: string) => {
  const { names, directories } = await walk(tree);
  return { digest: sha256(names.toSorted().join("\n")), directories };
};

const nearest = async (path: string): Promise<string> =>
  (await exists(path)) || dirname(path) === path ? path : nearest(dirname(path));

const settingDigest = (name: string, env: NodeJS.ProcessEnv) => {
  const value = env[name];
  return value === undefined ? "missing" : sha256(value);
};

const alwaysRead =
  /^(?:NODE_(?:ENV|OPTIONS|PATH|PRESERVE_\w+)|ESBUILD_\w+|TSC_\w+|(?:EXECUTOR|PUBLIC|VITE)_\w+)$/u;
const notInOutputs =
  /^(?:EXECUTOR_REUSE\w*|HOME|PATH|PWD|TMPDIR|TEMP|TMP|TERM|COLORTERM|NO_COLOR|FORCE_COLOR|NODE_DISABLE_COLORS|NODE_INSPECTOR_IPC|NODE_V8_COVERAGE|WATCH_REPORT_DEPENDENCIES)$/u;

const settingsNow = (names: Iterable<string>, env: NodeJS.ProcessEnv): Digests =>
  Object.fromEntries(
    [...new Set([...names, ...Object.keys(env).filter((name) => alwaysRead.test(name))])]
      .filter((name) => !notInOutputs.test(name))
      .toSorted()
      .map((name) => [name, settingDigest(name, env)]),
  );

const sameDigests = (left: Digests, right: Digests) => {
  const names = Object.keys(left);
  return (
    names.length === Object.keys(right).length && names.every((name) => left[name] === right[name])
  );
};

export type Moment = {
  readonly atMs: number;
  readonly wallMs: number;
  readonly runningMs: number;
};

export const fileClock = async (place: Place): Promise<Moment> => {
  const runningMs = performance.now();
  const wallMs = Date.now();
  const mark = join(place.root, records, `clock-${process.pid}-${randomUUID()}`);
  await mkdir(dirname(mark), { recursive: true });
  await writeFile(mark, "");
  const { mtimeMs } = await stat(mark);
  await rm(mark);
  return { atMs: mtimeMs, wallMs, runningMs };
};

const setBackSince = ({ wallMs, runningMs }: Moment) => {
  const ran = performance.now() - runningMs;
  return Date.now() - wallMs < ran * 0.999 - clockStepMs;
};

type Digest = {
  readonly digest: string;
  readonly takenAtMs: number;
  readonly round: number;
  readonly from: ReadonlyArray<string>;
};

export type Look = {
  readonly difference: (result: Result) => Promise<string | undefined>;
  readonly file: (name: string) => Promise<Digest>;
  readonly directory: (name: string) => Promise<Digest>;
  readonly around: (path: string) => Promise<Around>;
  readonly clockSetBack: () => Promise<boolean>;
};

export const lookIn = (place: Place, env: NodeJS.ProcessEnv = process.env): Look => {
  const known = new Map<string, Promise<Digest>>();
  const surrounding = new Map<string, Promise<Around>>();
  const made = fileClock(place);
  let latest = made;
  let round = 0;
  const once = (
    key: string,
    name: string,
    read: (
      path: string,
    ) => Promise<string | { digest: string; directories: ReadonlyArray<string> }>,
  ) => {
    const found = known.get(key);
    if (found !== undefined) return found;
    const path = join(place.root, name);
    const now = { clock: latest, round };
    const reading = now.clock.then(async ({ atMs }) => {
      const done = await read(path);
      const { digest, directories } =
        typeof done === "string" ? { digest: done, directories: [path] } : done;
      return { digest, takenAtMs: atMs, round: now.round, from: directories };
    });
    known.set(key, reading);
    return reading;
  };
  const file = (name: string) => once(`file ${name}`, name, digestOfFile);
  const directory = (name: string) => once(`directory ${name}`, name, digestOfDirectory);
  const unchanged = async (
    digests: Digests,
    kind: string,
    read: (path: string, name: string) => ReturnType<Parameters<typeof once>[2]>,
  ) => {
    const names = Object.keys(digests).toSorted(
      (a, b) => Number(a.includes("node_modules/")) - Number(b.includes("node_modules/")),
    );
    round += 1;
    latest = fileClock(place);
    const own = round;
    const same = async (name: string) => {
      const key = `${kind} ${name}`;
      const look = () => once(key, name, (path) => read(path, name));
      const first = await look();
      if (first.digest !== digests[name]) return false;
      if (first.round >= own) return true;
      const changed = await Promise.all(
        first.from.map((path) => changedSince(path, first.takenAtMs)),
      );
      if (!changed.includes(true)) return true;
      known.delete(key);
      return (await look()).digest === digests[name];
    };
    for (let start = 0; start < names.length; start += batch) {
      const all = await Promise.all(names.slice(start, start + batch).map(same));
      if (all.includes(false)) return names[start + all.indexOf(false)] || "the root folder";
    }
    return undefined;
  };
  return {
    file,
    directory,
    around: (path) => {
      const found = surrounding.get(path);
      if (found !== undefined) return found;
      const reading = latest.then(({ atMs }) => lookAround(path, atMs));
      surrounding.set(path, reading);
      return reading;
    },
    clockSetBack: () => made.then(setBackSince),
    difference: async (result) => {
      if (setBackSince(await made)) return "the clock";
      if (result.schema !== schema) return "the platform or this tool";
      const settings = settingsNow(Object.keys(result.settings), env);
      const setting = Object.keys({ ...result.settings, ...settings }).find(
        (name) => result.settings[name] !== settings[name],
      );
      if (setting !== undefined) return `the setting ${setting}`;
      const input = await unchanged(result.inputs, "file", digestOfFile);
      if (input !== undefined) return input;
      const names = await unchanged(result.directories, "directory", digestOfDirectory);
      if (names !== undefined) return `the names in ${names}`;
      const listing = await unchanged(
        result.listings,
        `listing ${result.unlisted.join()}`,
        (_, name) => digestOfListing(place.root, name, result.unlisted),
      );
      if (listing !== undefined) return `the names in ${listing}`;
      const tree = await unchanged(result.trees, "tree", digestOfTree);
      return tree === undefined ? undefined : `the names below ${tree.replace(/#.*$/u, "")}`;
    },
  };
};

const outputFiles = async (root: string, outputs: Outputs): Promise<ReadonlyArray<string>> => {
  if (outputs.kind === "none") return [];
  if (outputs.kind === "files") return outputs.paths;
  const entries = await orAbsent(
    readdir(join(root, outputs.path), { recursive: true, withFileTypes: true }),
    [],
  );
  return entries
    .filter((entry) => !entry.isDirectory())
    .map((entry) => portable(relative(root, join(entry.parentPath, entry.name))));
};

const digestsOf = async (
  names: ReadonlyArray<string>,
  read: (name: string) => Promise<string>,
): Promise<Digests> =>
  Object.fromEntries(
    await inBatches(names.toSorted(), async (name) => [name, await read(name)] as const),
  );

export const outputsAreCurrent = async (root: string, outputs: Outputs, result: Result) =>
  sameDigests(
    result.outputs,
    await digestsOf(await outputFiles(root, outputs), (name) => digestOfFile(join(root, name))),
  );

export const fits = (outputs: Outputs, result: Result) => {
  const names = Object.keys(result.outputs);
  if (outputs.kind === "none") return names.length === 0;
  if (outputs.kind === "files")
    return (
      names.length === outputs.paths.length && outputs.paths.every((name) => names.includes(name))
    );
  return (
    names.length > 0 &&
    names.every((name) => name.startsWith(`${outputs.path}/`) && !name.split("/").includes(".."))
  );
};

const exists = async (path: string) => (await orAbsent(lstat(path), undefined)) !== undefined;
const isPackages = (path: string) => `${path}${sep}`.includes(`${sep}node_modules${sep}`);

const ancestorsOf = (root: string, paths: Iterable<string>) => {
  const ancestors = new Set<string>();
  for (const path of paths)
    for (let at = dirname(path); !ancestors.has(at); at = dirname(at)) {
      ancestors.add(at);
      if (at === root) break;
    }
  return [...ancestors];
};

const existing = async (paths: ReadonlyArray<string>) =>
  (
    await inBatches(paths, (path) => orAbsent<string | undefined>(realpath(path), undefined))
  ).filter((path) => path !== undefined);

const packagesIn = async (modules: string) => {
  const entries = await readdir(modules);
  const names = await Promise.all(
    entries.map(async (entry) =>
      entry.startsWith("@")
        ? (await readdir(join(modules, entry))).map((name) => `${entry}/${name}`)
        : entry.startsWith(".")
          ? []
          : [entry],
    ),
  );
  return existing(names.flat().map((name) => join(modules, name, "package.json")));
};

const mapsOf = async (files: ReadonlyArray<string>) =>
  (
    await inBatches(
      files.filter((file) => /\.[cm]?js$/u.test(file)),
      async (file) => ((await exists(`${file}.map`)) ? [`${file}.map`] : []),
    )
  ).flat();

type Around = {
  readonly takenAtMs: number;
  readonly directories: ReadonlyArray<string>;
  readonly manifests: ReadonlyArray<string>;
};

const lookAround = async (at: string, takenAtMs: number): Promise<Around> => {
  const modules = join(at, "node_modules");
  const inModules = at.endsWith(`${sep}node_modules`);
  const listed = inModules || !(await exists(modules)) ? [] : [modules];
  const own = at.endsWith(`${sep}node_modules${sep}.bun`) ? [] : [at];
  const scoped = await Promise.all(
    [...listed, ...(inModules ? [at] : [])].map(async (directory) =>
      (await readdir(directory))
        .filter((name) => name.startsWith("@"))
        .map((name) => join(directory, name)),
    ),
  );
  const linked = await Promise.all(
    [...listed, ...(inModules && !at.endsWith(`${sep}.bun${sep}node_modules`) ? [at] : [])].map(
      packagesIn,
    ),
  );
  const manifests = await Promise.all(
    [join(at, "package.json"), ...(isPackages(at) ? [] : [join(at, "tsconfig.json")])].map(
      async (file) => ((await exists(file)) ? [file] : []),
    ),
  );
  return {
    takenAtMs,
    directories: [...own, ...listed, ...scoped.flat()],
    manifests: [...manifests.flat(), ...linked.flat()],
  };
};

const surroundings = async (root: string, files: ReadonlyArray<string>, look: Look) => {
  const named = new Set(await existing(ancestorsOf(root, files)));
  const ancestors = new Set([
    ...named,
    ...ancestorsOf(
      root,
      [...named].map((path) => join(path, "a")),
    ),
  ]);
  const around = await inBatches([...ancestors], look.around);
  return {
    takenAtMs: Math.min(...around.map(({ takenAtMs }) => takenAtMs)),
    directories: new Set(around.flatMap(({ directories }) => directories)),
    manifests: new Set(around.flatMap(({ manifests }) => manifests)),
  };
};

const changedSince = async (path: string, startedAtMs: number) => {
  const found = await orAbsent(stat(path), undefined);
  if (found === undefined) return true;
  return Math.max(found.mtimeMs, found.nlink > 1 ? 0 : found.ctimeMs) >= startedAtMs - clockStepMs;
};

const generatedPaths = [
  ".lab",
  ".local",
  "apps/hosted/cloud/.generated",
  "packages/apps-next/node_modules",
  "packages/apps/.apps-build-",
  "packages/apps/.generated",
  "packages/apps/dist",
];
const besideGenerated = [
  ...new Set(generatedPaths.map((path) => (path.includes("/") ? dirname(path) : ""))),
];

export type Start = Moment & { readonly names: Digests };

const namesBesideGenerated = (root: string) =>
  digestsOf(besideGenerated, (name) => digestOfListing(root, name, generatedPaths));

export const begin = async (place: Place): Promise<Start> => {
  const now = await fileClock(place);
  return { ...now, names: await namesBesideGenerated(place.root) };
};

const writeAtomically = async (file: string, content: string | Uint8Array) => {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const staged = `${file}.${process.pid}-${randomUUID()}.staged`;
  await writeFile(staged, content);
  await rename(staged, file);
};

export const forgetResult = (place: Place, step: string) =>
  rm(recordFile(place, step), { force: true });

export const recordResult = async (
  place: Place,
  done: {
    readonly step: string;
    readonly started: Start;
    readonly reads: Reads;
    readonly outputs: Outputs;
    readonly made: ReadonlyMap<string, string>;
    readonly text: string;
    readonly env?: NodeJS.ProcessEnv;
  },
  look: Look = lookIn(place),
): Promise<Result | string> => {
  const at = (name: string) => join(place.root, name);
  const portableName = (path: string) => portable(relative(place.root, path));
  const inside = (path: string) => path === place.root || path.startsWith(`${place.root}${sep}`);
  const unlisted = [
    "packages/apps/.generated",
    ...(done.reads.derived ?? []),
    ...(done.outputs.kind === "directory" ? [done.outputs.path] : []),
    ...(done.outputs.kind === "files" ? done.outputs.paths : []),
  ];
  const isDerived = (path: string) => unlisted.some((name) => path.startsWith(at(name)));
  const absolute = (paths: Iterable<string> = []) =>
    [...new Set([...paths].map((path) => resolve(place.root, path)))].filter(
      (path) => !isDerived(path),
    );
  const real = async (paths: ReadonlyArray<string>) => [
    ...new Set(
      (await inBatches(paths, (path) => orAbsent(realpath(path), path))).filter(
        (path) => !isDerived(path),
      ),
    ),
  ];
  for (const path of absolute(done.reads.written))
    if (inside(path) && (await exists(path)))
      return `it also wrote ${portableName(path)}, which is not one of its known outputs`;
  const named = absolute(done.reads.files);
  const read = await real(named);
  const files = [...new Set([...read, ...(await mapsOf(read))])];
  const absent = absolute(done.reads.absent);
  const listed = await real(absolute(done.reads.directories));
  const outside = [...named, ...files, ...absent, ...listed].find((path) => !inside(path));
  if (outside !== undefined) return `it read ${outside}, which is outside this checkout`;
  const { directories, manifests, takenAtMs } = await surroundings(place.root, named, look);
  const linked = [...directories, ...manifests].find((path) => !inside(path));
  if (linked !== undefined) return `it read from ${linked}, which is outside this checkout`;
  const trees = [...(done.reads.trees ?? [])];
  const inputs = [...new Set([...files, ...manifests, ...absent])];
  const since = new Map<string, number>();
  const seen = async (name: string, reading: Promise<Digest>) => {
    const { digest, takenAtMs: taken } = await reading;
    since.set(at(name), Math.min(done.started.atMs, taken));
    return digest;
  };
  const walked = new Set<string>();
  const result: Result = {
    schema,
    step: done.step,
    settings: settingsNow(done.reads.settings, done.env ?? process.env),
    inputs: await digestsOf(inputs.map(portableName), (name) => seen(name, look.file(name))),
    directories: await digestsOf([...directories].map(portableName), (name) =>
      seen(name, look.directory(name)),
    ),
    listings: await digestsOf(listed.map(portableName), (name) =>
      digestOfListing(place.root, name, unlisted),
    ),
    unlisted,
    trees: await digestsOf(trees, async (name) => {
      const tree = await digestOfTree(at(name));
      for (const path of tree.directories) walked.add(await nearest(path));
      return tree.digest;
    }),
    outputs: Object.fromEntries([...done.made].toSorted(([a], [b]) => (a < b ? -1 : 1))),
    text: done.text,
  };
  if (!fits(done.outputs, result)) return "it did not make all of its known outputs, or others";
  if (!(await outputsAreCurrent(place.root, done.outputs, result)))
    return "its outputs are not the ones it made; another build may have run beside it";
  if (setBackSince(done.started) || (await look.clockSetBack()))
    return "the clock was set back while it ran";
  const looked = new Set([
    ...absent,
    ...Object.keys(result.inputs)
      .filter((name) => result.inputs[name] === "missing")
      .map(at),
  ]);
  for (const path of looked)
    if (await exists(path)) return `${portableName(path)} appeared while it ran`;
  const beside = await namesBesideGenerated(place.root);
  const renamed = besideGenerated.find((name) => beside[name] !== done.started.names[name]);
  if (renamed !== undefined)
    return `the names in ${renamed || "the root folder"} changed while it ran`;
  const watched = new Map<string, number>();
  const watch = (path: string, from: number) =>
    watched.set(path, Math.min(from, watched.get(path) ?? from));
  for (const path of [...files, ...manifests]) watch(path, since.get(path) ?? done.started.atMs);
  const compared = new Set(besideGenerated.map(at));
  for (const path of [...directories, ...listed, ...walked])
    if (!compared.has(path) && !isDerived(path))
      watch(path, Math.min(done.started.atMs, takenAtMs));
  const changed = await inBatches([...watched], async ([path, from]) =>
    (await changedSince(path, from)) ? [path] : [],
  );
  const [first] = changed.flat();
  if (first !== undefined) return `${portableName(first)} changed while it ran`;
  await writeAtomically(recordFile(place, done.step), JSON.stringify(result));
  return result;
};

const parse = (text: string): Result | undefined => {
  try {
    const result: Result = JSON.parse(text);
    return result.schema === schema ? result : undefined;
  } catch {
    return undefined;
  }
};

const readResult = async (file: string) => {
  const text = await orAbsent<string | undefined>(readFile(file, "utf8"), undefined);
  return text === undefined ? undefined : parse(text);
};

const newestFirst = async (directory: string) => {
  const names = (await orAbsent(readdir(directory), [])).filter((name) => name.endsWith(".json"));
  const dated = await inBatches(names, async (name) => {
    const file = join(directory, name);
    return {
      file,
      at: await orAbsent(
        stat(file).then((found) => found.mtimeMs),
        0,
      ),
    };
  });
  return dated.toSorted((a, b) => b.at - a.at).map(({ file }) => file);
};

export const changedSinceRecorded = async (place: Place, step: string, look: Look) => {
  const own = await readResult(recordFile(place, step));
  return own === undefined ? undefined : look.difference(own);
};

const usable = async (file: string, known: Known, look: Look): Promise<Result | undefined> => {
  const result = await readResult(file);
  return result !== undefined &&
    result.step === known.id &&
    fits(known.outputs, result) &&
    (await look.difference(result)) === undefined
    ? result
    : undefined;
};

export const recordedHere = (place: Place, known: Known, look: Look): Promise<Result | undefined> =>
  usable(recordFile(place, known.id), known, look);

export const findResult = async (
  place: Place,
  known: Known,
  look: Look,
): Promise<Result | undefined> => {
  const own = await recordedHere(place, known, look);
  if (own !== undefined) return own;
  for (const file of await newestFirst(stepStore(place, known.id))) {
    const shared = await usable(file, known, look);
    if (shared === undefined) continue;
    await touch(file);
    return shared;
  }
  return undefined;
};

export const keepRecord = (place: Place, result: Result) =>
  writeAtomically(recordFile(place, result.step), JSON.stringify(result));

const touch = (path: string) => {
  const now = new Date();
  return orAbsent(
    utimes(path, now, now).then(() => true),
    false,
  );
};

const prune = async (place: Place, step: string) => {
  const files = await newestFirst(stepStore(place, step));
  if (files.length <= keptPerStep) return;
  for (const file of files.slice(keptPerStep)) await rm(file, { force: true });
  const shelves = join(place.store, "files");
  for (const shelf of await orAbsent(readdir(shelves), []))
    for (const name of await orAbsent(readdir(join(shelves, shelf)), [])) {
      const file = join(shelves, shelf, name);
      const found = await orAbsent(stat(file), undefined);
      if (found !== undefined && found.mtimeMs < Date.now() - unusedMs)
        await rm(file, { force: true });
    }
};

export const shareResult = async (place: Place, result: Result) => {
  if (await orAbsent(lstat(join(place.root, records, "only-here")), undefined)) return "only-here";
  await inBatches(Object.entries(result.outputs), async ([name, digest]) => {
    const kept = objectFile(place, digest);
    if (await touch(kept)) return;
    const content = await readFile(join(place.root, name));
    if (sha256(content) !== digest) throw new Error(`${name} changed while it was being kept`);
    await writeAtomically(kept, content);
  });
  const text = JSON.stringify(result);
  const file = join(stepStore(place, result.step), `${sha256(text)}.json`);
  if (!(await touch(file))) await writeAtomically(file, text);
  await prune(place, result.step);
  return "shared";
};

export const fetchOutputs = async (place: Place, result: Result, into: string) => {
  const intact = await inBatches(Object.entries(result.outputs), async ([name, digest]) => {
    const target = join(into, name);
    await mkdir(dirname(target), { recursive: true });
    const kept = objectFile(place, digest);
    if (await touch(kept)) await orAbsent(copyFile(kept, target), undefined);
    return (await digestOfFile(target)) === digest;
  });
  return !intact.includes(false);
};
