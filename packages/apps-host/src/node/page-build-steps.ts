import { Effect, FileSystem, Option, Path, Stream } from "effect";
import {
  PAGE_LIMITS,
  PageBuildFailed,
  bytesOfPageFile,
  pageFileOf,
  type PageFile,
  type PageSource,
} from "./page-build.ts";

const LOCKFILES = ["bun.lock", "bun.lockb", "package-lock.json", "yarn.lock", "pnpm-lock.yaml"];
const OUTPUT_LIMIT = 8_000;

// eslint-disable-next-line no-control-regex
const ansi = /\u001b\[[0-9;]*[A-Za-z]/gu;
const OUTPUT_KEPT = 64_000;

export const OUTPUT_PRINTED_LIMIT = 64_000_000;

export const keptOutput = <E, R>(
  output: Stream.Stream<Uint8Array, E, R>,
  stage: "install" | "build",
) =>
  Effect.suspend(() => {
    let printed = 0;
    return output.pipe(
      Stream.mapEffect((chunk: Uint8Array) => {
        printed += chunk.length;
        return printed > OUTPUT_PRINTED_LIMIT
          ? Effect.fail(
              new PageBuildFailed({
                stage,
                message: `The page's ${stage} printed more than ${OUTPUT_PRINTED_LIMIT / 1_000_000} MB of output, the limit for what a page's ${stage} may print. The ${stage} was stopped.`,
              }),
            )
          : Effect.succeed(chunk);
      }),
      Stream.runFold(
        () => new Uint8Array(0),
        (kept: Uint8Array, chunk: Uint8Array) => {
          if (chunk.length >= OUTPUT_KEPT) return chunk.slice(chunk.length - OUTPUT_KEPT);
          const joined = new Uint8Array(Math.min(OUTPUT_KEPT, kept.length + chunk.length));
          const fromKept = joined.length - chunk.length;
          joined.set(kept.subarray(kept.length - fromKept), 0);
          joined.set(chunk, fromKept);
          return joined;
        },
      ),
      Effect.map((bytes) => new TextDecoder().decode(bytes)),
    );
  });

export const outputTail = (text: string) => {
  const clean = text.replace(ansi, "").trim();
  return clean.length > OUTPUT_LIMIT ? `…${clean.slice(-OUTPUT_LIMIT)}` : clean;
};

export const hasLockfile = (source: PageSource) =>
  LOCKFILES.some((name) => source[name] !== undefined);

const manifestOf = (source: PageSource) => {
  const manifest = source["package.json"];
  if (manifest === undefined) return undefined;
  try {
    return JSON.parse(
      typeof manifest === "string" ? manifest : new TextDecoder().decode(manifest),
    ) as Record<string, unknown> & {
      dependencies?: Record<string, unknown>;
      devDependencies?: Record<string, unknown>;
    };
  } catch {
    return undefined;
  }
};

const withoutApps = (source: PageSource) => {
  const manifest = manifestOf(source) ?? {};
  const drop = (dependencies: Record<string, unknown> | undefined) =>
    dependencies === undefined
      ? undefined
      : Object.fromEntries(Object.entries(dependencies).filter(([name]) => name !== "apps"));
  return JSON.stringify({
    ...manifest,
    dependencies: drop(manifest.dependencies),
    devDependencies: drop(manifest.devDependencies),
  });
};

export const sourceProblem = (source: PageSource): string | undefined => {
  if (source["ui/package.json"] !== undefined)
    return "ui/ has its own package.json. An app has one package.json, at its root: move the page's dependencies there, so the page and the server share one copy of Effect.";
  if (source["package.json"] === undefined) return "The app has no package.json.";
  const parsed = manifestOf(source);
  if (parsed === undefined) return "The app's package.json is not valid JSON.";
  if (parsed.dependencies?.vite === undefined && parsed.devDependencies?.vite === undefined)
    return 'The app has ui/index.html but does not list "vite" in package.json. Add vite (and the plugins its vite.config.ts uses) to devDependencies.';
  return undefined;
};

const REGISTRY_SETTINGS = new Set([
  "bunfig.toml",
  ".npmrc",
  ".yarnrc",
  ".yarnrc.yml",
  ".pnpmfile.cjs",
]);

export const isRegistrySetting = (path: string) =>
  REGISTRY_SETTINGS.has(path.slice(path.lastIndexOf("/") + 1));

const registrySpecifier = (specifier: string) => {
  const target = specifier.startsWith("npm:")
    ? specifier.slice(specifier.lastIndexOf("@") > 4 ? specifier.lastIndexOf("@") + 1 : 4)
    : specifier;
  return !/^(?:[a-z][\w+.-]*:|\.{0,2}\/|~|[\w.-]+\/[\w.-]+(?:#.*)?$)/iu.test(target);
};

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;

const offRegistry = (value: unknown, at: string): ReadonlyArray<string> => {
  if (typeof value === "string") return registrySpecifier(value) ? [] : [`${at}: ${value}`];
  if (value !== null && typeof value === "object")
    return Object.entries(value).flatMap(([name, nested]) => offRegistry(nested, `${at}.${name}`));
  return [];
};

const lockfileAddresses = (source: PageSource, registry: string) =>
  LOCKFILES.flatMap((name) => {
    const lockfile = source[name];
    if (lockfile === undefined) return [];
    const text = typeof lockfile === "string" ? lockfile : new TextDecoder().decode(lockfile);
    return [...text.matchAll(/(?:git\+|git:|github:|https?:\/\/)[^"'\s,]*/giu)]
      .map((match) => match[0])
      .filter((address) => !address.startsWith(registry))
      .map((address) => `${name}: ${address}`);
  });

export const registryOnlyProblem = (source: PageSource, registry: string): string | undefined => {
  const manifest = manifestOf(source) ?? {};
  const found = [
    ...lockfileAddresses(source, registry.endsWith("/") ? registry : `${registry}/`),
    ...DEPENDENCY_FIELDS.flatMap((field) => offRegistry(manifest[field], field)),
    ...offRegistry(manifest.overrides, "overrides"),
    ...offRegistry(manifest.resolutions, "resolutions"),
  ];
  return found.length === 0
    ? undefined
    : `The page is built only from the package registry, and the app asks for packages from elsewhere: ${found.slice(0, 5).join(", ")}. Use registry versions (an npm: alias to a registry package is fine), or build ui/ yourself and deploy ui/dist/.`;
};

export const writeSource = (
  directory: string,
  source: PageSource,
  appsPackage: Readonly<Record<string, string>> | undefined,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const written: Record<string, string | Uint8Array> = { ...source };
    if (appsPackage !== undefined) written["package.json"] = withoutApps(source);
    for (const [file, content] of Object.entries(written)) {
      if (isRegistrySetting(file)) continue;
      const target = path.join(directory, file);
      if (!target.startsWith(`${directory}${path.sep}`))
        return yield* new PageBuildFailed({
          stage: "source",
          message: `${file} is outside the app.`,
        });
      yield* fs.makeDirectory(path.dirname(target), { recursive: true });
      yield* fs.writeFile(target, bytesOfPageFile(content));
    }
  });

export const injectAppsPackage = (
  directory: string,
  appsPackage: Readonly<Record<string, string>> | undefined,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    for (const [file, content] of Object.entries(appsPackage ?? {})) {
      const target = path.join(directory, "node_modules", "apps", file);
      yield* fs.makeDirectory(path.dirname(target), { recursive: true });
      yield* fs.writeFileString(target, content);
    }
  });

export const viteOf = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const vite = path.join(directory, "node_modules", "vite", "bin", "vite.js");
    if (!(yield* fs.exists(vite)))
      return yield* new PageBuildFailed({
        stage: "install",
        message: "vite did not install: list it in the app's package.json.",
      });
    return vite;
  });

export const collectOutput = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    if (!(yield* fs.exists(root)))
      return yield* new PageBuildFailed({ stage: "output", message: "vite build wrote nothing." });
    const plain: Array<{ readonly entry: string; readonly full: string; readonly size: number }> =
      [];
    for (const entry of (yield* fs.readDirectory(root, { recursive: true })).sort()) {
      const full = path.join(root, entry);
      const linked = yield* Effect.option(fs.readLink(full));
      const info = yield* fs.stat(full);
      if (
        Option.isSome(linked) ||
        (info.type === "File" && Option.getOrElse(info.nlink, () => 1n) > 1n)
      )
        return yield* new PageBuildFailed({
          stage: "output",
          message: `The build's output has a link, ${entry}; a page is plain files.`,
        });
      if (info.type !== "File") continue;
      plain.push({ entry, full, size: Number(info.size) });
    }
    const outsized = (message: string) => new PageBuildFailed({ stage: "output", message });
    if (plain.length > PAGE_LIMITS.files)
      return yield* outsized(
        `The page has ${plain.length} files; the limit is ${PAGE_LIMITS.files}.`,
      );
    const large = plain.find((file) => file.size > PAGE_LIMITS.fileBytes);
    if (large !== undefined)
      return yield* outsized(
        `The page's ${large.entry} is ${large.size} bytes; the limit is ${PAGE_LIMITS.fileBytes}.`,
      );
    const total = plain.reduce((sum, file) => sum + file.size, 0);
    if (total > PAGE_LIMITS.totalBytes)
      return yield* outsized(`The page is ${total} bytes; the limit is ${PAGE_LIMITS.totalBytes}.`);
    const files: Array<PageFile> = [];
    for (const file of plain)
      files.push(pageFileOf(file.entry.split(path.sep).join("/"), yield* fs.readFile(file.full)));
    return files;
  });
