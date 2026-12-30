import * as esbuild from "esbuild-wasm/lib/browser.js";
import esbuildWasm from "esbuild-wasm/esbuild.wasm";
import { packageImport } from "@executor-js/sdk/package-imports";
import type { InMemoryFileSystem } from "@cloudflare/worker-bundler";

export const VENDORED = ["effect"] as const;

export const vendoredPackage = (
  specifier: string,
  roots: ReadonlyArray<string> = VENDORED,
): string | undefined =>
  roots.find((name) => specifier === name || specifier.startsWith(`${name}/`));

const importOf = (roots: ReadonlyArray<string>) =>
  new RegExp(
    `^(${roots.map((name) => name.replaceAll("/", "\\/").replaceAll(".", "\\.")).join("|")})(\\/.*)?$`,
  );

export const externalsFor = (roots: ReadonlyArray<string>): esbuild.Plugin => ({
  name: "executor-vendored-externals",
  setup(build) {
    build.onResolve({ filter: importOf(roots) }, (args) => ({ path: args.path, external: true }));
  },
});

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const manifests = new WeakMap<InMemoryFileSystem, Map<string, Record<string, unknown>>>();

const manifestAt = (files: InMemoryFileSystem, path: string) => {
  let cache = manifests.get(files);
  if (cache === undefined) {
    cache = new Map();
    manifests.set(files, cache);
  }
  const known = cache.get(path);
  if (known !== undefined) return known;
  const parsed = record(JSON.parse(files.read(path) ?? "null"));
  if (parsed !== undefined) cache.set(path, parsed);
  return parsed;
};

const packageOf = (specifier: string) => {
  const parts = specifier.split("/");
  const name = specifier.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] ?? "");
  return { name, subpath: `.${specifier.slice(name.length)}` };
};

const CONDITIONS = ["workerd", "worker", "browser", "import", "default"];

const conditional = (target: unknown): string | undefined => {
  if (typeof target === "string") return target;
  const options = record(target);
  if (options === undefined) return undefined;
  for (const condition of CONDITIONS) {
    if (!(condition in options)) continue;
    const chosen = conditional(options[condition]);
    if (chosen !== undefined) return chosen;
  }
  return undefined;
};

const exportTarget = (exports: Record<string, unknown>, subpath: string): string | undefined => {
  if (!Object.keys(exports).some((key) => key.startsWith(".")))
    return subpath === "." ? conditional(exports) : undefined;
  const exact = exports[subpath];
  if (exact === null) return undefined;
  if (exact !== undefined) return conditional(exact);
  for (const [pattern, choices] of Object.entries(exports)) {
    const star = pattern.indexOf("*");
    const target = conditional(choices);
    if (star < 0 || target === undefined) continue;
    const prefix = pattern.slice(0, star);
    const suffix = pattern.slice(star + 1);
    if (!subpath.startsWith(prefix) || !subpath.endsWith(suffix)) continue;
    const middle = subpath.slice(prefix.length, subpath.length - suffix.length);
    const blocked = Object.entries(exports).some(([other, value]) => {
      if (value !== null || !other.includes("*")) return false;
      const at = other.indexOf("*");
      const before = other.slice(0, at);
      const after = other.slice(at + 1);
      return (
        subpath.length >= before.length + after.length &&
        subpath.startsWith(before) &&
        subpath.endsWith(after)
      );
    });
    if (!blocked) return target.replace("*", middle);
  }
  return undefined;
};

const normalize = (path: string) => {
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
};

const dirname = (path: string) => path.split("/").slice(0, -1).join("/");

export const resolveBare = (files: InMemoryFileSystem, specifier: string) => {
  const { name, subpath } = packageOf(specifier);
  const manifest = manifestAt(files, `node_modules/${name}/package.json`);
  const exports = record(manifest?.exports);
  const target =
    exports === undefined
      ? subpath === "."
        ? String(manifest?.module ?? manifest?.main ?? "index.js")
        : subpath
      : exportTarget(exports, subpath);
  return target === undefined ? undefined : normalize(`node_modules/${name}/${target}`);
};

const browserMapped = (files: InMemoryFileSystem, path: string) => {
  const parts = path.split("/");
  const at = parts.lastIndexOf("node_modules");
  const width = parts[at + 1]?.startsWith("@") === true ? 2 : 1;
  const root = parts.slice(0, at + 1 + width).join("/");
  const browser = record(manifestAt(files, `${root}/package.json`)?.browser);
  const mapped = browser?.[`./${path.slice(root.length + 1)}`];
  return typeof mapped === "string" ? normalize(`${root}/${mapped}`) : path;
};

const memoryFiles = (files: InMemoryFileSystem): esbuild.Plugin => ({
  name: "executor-vendor-files",
  setup(build) {
    build.onResolve({ filter: new RegExp(".*") }, (args) => {
      const mapped = args.path.startsWith("#")
        ? packageImport((path) => files.read(path), args.importer, args.path, [
            args.kind === "import-statement" || args.kind === "dynamic-import"
              ? "import"
              : "require",
            "production",
            ...(build.initialOptions.conditions ?? []),
          ])
        : undefined;
      if (mapped !== undefined && "problem" in mapped)
        return args.kind === "import-statement"
          ? { errors: [{ text: mapped.problem }] }
          : { path: args.path, external: true };
      const specifier = mapped?.target ?? args.path;
      const importer = mapped === undefined ? args.importer : `${mapped.root}/package.json`;
      if (specifier.startsWith("cloudflare:") || specifier.startsWith("node:"))
        return { path: specifier, external: true };
      const path =
        args.kind === "entry-point"
          ? args.path
          : specifier.startsWith(".") || specifier.startsWith("/")
            ? normalize(`${dirname(importer)}/${specifier}`)
            : resolveBare(files, specifier);
      const found =
        path === undefined
          ? undefined
          : [path, `${path}.js`, `${path}.mjs`, `${path}/index.js`, `${path}/index.mjs`].find(
              (candidate) => files.read(candidate) !== null,
            );
      if (found === undefined)
        return { errors: [{ text: `Cannot resolve ${args.path} from ${args.importer}` }] };
      return { path: browserMapped(files, found), namespace: "vendor" };
    });
    build.onLoad({ filter: new RegExp(".*"), namespace: "vendor" }, (args) => ({
      contents: files.read(args.path) ?? "",
      loader: "js",
      resolveDir: dirname(args.path),
    }));
  },
});

export const buildVendor = async (
  files: InMemoryFileSystem,
  specifiers: ReadonlyArray<string>,
  wasmModule: WebAssembly.Module = esbuildWasm,
): Promise<Record<string, string>> => {
  const entryPoints: Record<string, string> = {};
  const aliases = new Map<string, string>();
  const taken = new Set<string>();
  for (const [index, specifier] of specifiers.entries()) {
    const path = resolveBare(files, specifier);
    if (path === undefined) throw new Error(`Cannot resolve ${specifier}`);
    const folded = specifier.toLowerCase();
    const entry = taken.has(folded) ? `${specifier}__${index}` : specifier;
    taken.add(folded);
    entryPoints[entry] = path;
    if (entry !== specifier) aliases.set(entry, specifier);
  }
  try {
    await esbuild.initialize({ wasmModule, worker: false });
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes("more than once")) throw error;
  }
  const result = await esbuild
    .build({
      entryPoints,
      bundle: true,
      splitting: true,
      format: "esm",
      platform: "browser",
      conditions: ["workerd", "worker", "browser"],
      target: "es2022",
      outdir: "/vendor",
      write: false,
      metafile: true,
      plugins: [memoryFiles(files)],
      logLevel: "silent",
    })
    .finally(() => esbuild.stop());
  const exportsOf = (relative: string) =>
    Object.entries(result.metafile?.outputs ?? {}).find(([path]) =>
      path.endsWith(`vendor/${relative}`),
    )?.[1].exports ?? [];
  const modules: Record<string, string> = {};
  for (const output of result.outputFiles) {
    const relative = output.path.replace(/^\/vendor\//u, "");
    const entry = relative.endsWith(".js") ? relative.slice(0, -3) : relative;
    const alias = aliases.get(entry);
    if (alias === undefined) {
      modules[specifiers.includes(entry) ? entry : relative] = output.text;
      continue;
    }
    modules[relative] = output.text;
    const file = `./${relative.split("/").pop() ?? relative}`;
    modules[alias] = `export * from ${JSON.stringify(file)};\n${
      exportsOf(relative).includes("default")
        ? `export { default } from ${JSON.stringify(file)};\n`
        : ""
    }`;
  }
  return modules;
};

export const VENDOR_BUILD = "esbuild-wasm 0.28.1, esm, splitting, workerd/worker/browser";

const hex = (digest: ArrayBuffer) =>
  [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

const sha256 = async (text: string) =>
  hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));

const packagesBehind = (files: InMemoryFileSystem, roots: ReadonlyArray<string>) => {
  const found = new Set<string>();
  const pending = [...roots];
  while (pending.length > 0) {
    const name = pending.pop() ?? "";
    if (found.has(name)) continue;
    const manifest = manifestAt(files, `node_modules/${name}/package.json`);
    if (manifest === undefined) continue;
    found.add(name);
    for (const field of ["dependencies", "peerDependencies", "optionalDependencies"])
      pending.push(...Object.keys(record(manifest[field]) ?? {}));
  }
  return [...found].sort();
};

const HASH_CONCURRENCY = 8;

const contentHash = async (files: InMemoryFileSystem, packages: ReadonlyArray<string>) => {
  const encoder = new TextEncoder();
  const paths = packages.flatMap((name) => files.list(`node_modules/${name}/`).sort());
  const lines = Array.from({ length: paths.length }, () => "");
  let next = 0;
  const worker = async () => {
    for (;;) {
      const index = next++;
      const path = paths[index];
      if (path === undefined) return;
      const bytes = files.readBinary(path) ?? encoder.encode(files.read(path) ?? "");
      lines[index] = `${path} ${hex(await crypto.subtle.digest("SHA-256", bytes))}`;
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(HASH_CONCURRENCY, paths.length) }, () => worker()),
  );
  return sha256(lines.join("\n"));
};

export const publicEntryPoints = (files: InMemoryFileSystem, name: string) => {
  const exports = record(manifestAt(files, `node_modules/${name}/package.json`)?.exports);
  if (exports === undefined)
    return files.read(`node_modules/${name}/package.json`) === null ? [] : [name];
  const entries = new Set<string>();
  for (const [key, target] of Object.entries(exports)) {
    if (key === "./package.json" || target === null) continue;
    if (!key.includes("*")) {
      entries.add(key === "." ? name : `${name}${key.slice(1)}`);
      continue;
    }
    if (typeof target !== "string") continue;
    const [before = "", after = ""] = target.split("*");
    const [keyBefore = "", keyAfter = ""] = key.split("*");
    const prefix = normalize(`node_modules/${name}/${before}`);
    for (const path of files.list(`${prefix}`)) {
      const relative = `./${path.slice(`node_modules/${name}/`.length)}`;
      if (!relative.startsWith(before) || !relative.endsWith(after)) continue;
      const middle = relative.slice(before.length, relative.length - after.length);
      const specifier = `${name}${keyBefore.slice(1)}${middle}${keyAfter}`;
      if (resolveBare(files, specifier) === path) entries.add(specifier);
    }
  }
  return [...entries].sort();
};

export const vendorKeyFor = async (
  files: InMemoryFileSystem,
  roots: ReadonlyArray<string> = VENDORED,
  imported: ReadonlyArray<string> = [],
) => {
  const packages = packagesBehind(files, roots);
  const entries = [
    ...new Set([...VENDORED.flatMap((name) => publicEntryPoints(files, name)), ...imported]),
  ].sort();
  const content = await contentHash(files, packages);
  const key = await sha256(
    JSON.stringify({
      bundler: VENDOR_BUILD,
      packages,
      content,
      imports: imported.length === 0 ? "all" : entries,
    }),
  );
  return { key, packages, entries };
};

export const vendorSetFor = async (
  files: InMemoryFileSystem,
  wasmModule?: WebAssembly.Module,
  roots: ReadonlyArray<string> = VENDORED,
  imported: ReadonlyArray<string> = [],
) => {
  const set = await vendorKeyFor(files, roots, imported);
  return { ...set, modules: await buildVendor(files, set.entries, wasmModule) };
};
