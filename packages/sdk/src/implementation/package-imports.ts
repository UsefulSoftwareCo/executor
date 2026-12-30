import type { InMemoryFileSystem } from "@cloudflare/worker-bundler";
import type { Plugin } from "esbuild";
import { canParseUrl } from "@executor-js/utils/url";

export type ReadFile = InMemoryFileSystem["read"];

type Choice = { readonly target: string } | { readonly invalid: string } | null | undefined;

export type PackageImport =
  | {
      readonly root: string;
      readonly target: string;
    }
  | { readonly problem: string };

const record = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;

const decoded = (segment: string) => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined;
  }
};

const leavesPackage = (path: string) =>
  path.includes("\\") ||
  path.split("/").some((segment) => {
    const name = decoded(segment)?.toLowerCase();
    return (
      name === undefined ||
      name === "." ||
      name === ".." ||
      name === "node_modules" ||
      /[\\/]/u.test(name)
    );
  });

const runtimeModule = /^(?:node|cloudflare):/u;

const namesPackage = (target: string) =>
  target !== "" &&
  !/^[./#]/u.test(target) &&
  (runtimeModule.test(target) || !canParseUrl(target)) &&
  !leavesPackage(target);

const chosen = (
  value: unknown,
  star: string | undefined,
  conditions: ReadonlySet<string>,
): Choice => {
  if (value === null) return null;
  if (typeof value === "string") {
    const target = star === undefined ? value : value.replaceAll("*", () => star);
    const usable = value.startsWith("./")
      ? (path: string) => !leavesPackage(path.slice(2))
      : namesPackage;
    return usable(value) && usable(target) ? { target } : { invalid: value };
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return null;
    let last: Choice;
    for (const each of value) {
      const next = chosen(each, star, conditions);
      if (next === undefined) continue;
      if (next !== null && "target" in next) return next;
      last = next;
    }
    return last;
  }
  const options = record(value);
  if (options === undefined) return { invalid: String(value) };
  for (const [condition, inner] of Object.entries(options)) {
    if (condition !== "default" && !conditions.has(condition)) continue;
    const found = chosen(inner, star, conditions);
    if (found !== undefined) return found;
  }
  return undefined;
};

const entryFor = (imports: Readonly<Record<string, unknown>>, specifier: string) => {
  if (Object.hasOwn(imports, specifier) && !specifier.includes("*"))
    return { value: imports[specifier], star: undefined };
  const best = Object.keys(imports)
    .flatMap((key) => {
      const [before, after, ...more] = key.split("*");
      return before !== undefined &&
        after !== undefined &&
        more.length === 0 &&
        specifier.length >= key.length &&
        specifier.startsWith(before) &&
        specifier.endsWith(after)
        ? [{ key, before, after }]
        : [];
    })
    .toSorted((a, b) => b.before.length - a.before.length || b.key.length - a.key.length)[0];
  return best === undefined
    ? undefined
    : {
        value: imports[best.key],
        star: specifier.slice(best.before.length, specifier.length - best.after.length),
      };
};

const scopeOf = (read: ReadFile, importer: string) => {
  const parts = importer.split("/").filter((part) => part !== "");
  while (parts.length > 0) {
    parts.pop();
    if (parts.at(-1) === "node_modules") return undefined;
    const root = parts.join("/");
    const manifest = read(root === "" ? "package.json" : `${root}/package.json`);
    if (manifest !== null) return { root, manifest };
  }
  return undefined;
};

export const packageImport = (
  read: ReadFile,
  importer: string,
  specifier: string,
  conditions: Iterable<string>,
): PackageImport => {
  const scope = scopeOf(read, importer);
  if (scope === undefined)
    return { problem: `"${specifier}" has no package.json to map it, from ${importer}.` };
  const file = scope.root === "" ? "package.json" : `${scope.root}/package.json`;
  let manifest: unknown;
  try {
    manifest = JSON.parse(scope.manifest);
  } catch {
    return { problem: `${file} is not valid JSON, so "${specifier}" cannot be resolved.` };
  }
  if (specifier === "#" || specifier.endsWith("/"))
    return { problem: `"${specifier}" is not a name a package.json can map.` };
  const entry = entryFor(record(record(manifest)?.imports) ?? {}, specifier);
  if (entry === undefined || entry.value === null)
    return { problem: `"${specifier}" is not defined in the imports of ${file}.` };
  if (entry.star !== undefined && leavesPackage(entry.star))
    return {
      problem: `"${specifier}" fills a wildcard in the imports of ${file} with "${entry.star}", which could leave the package.`,
    };
  const choice = chosen(entry.value, entry.star, new Set(conditions));
  if (choice === undefined || choice === null)
    return { problem: `"${specifier}" in the imports of ${file} has no target for this build.` };
  if ("invalid" in choice)
    return {
      problem: `"${specifier}" in the imports of ${file} points to "${choice.invalid}". A target must be a file inside the package, starting with "./", or the name of another package or runtime module.`,
    };
  return { root: scope.root, target: choice.target };
};

const conditionByKind: Readonly<Record<string, string>> = {
  "import-statement": "import",
  "dynamic-import": "import",
  "require-call": "require",
  "require-resolve": "require",
  "import-rule": "style",
};

export const packageImports = (read: ReadFile): Plugin => ({
  name: "executor-package-imports",
  setup(build) {
    build.onResolve({ filter: /^#/ }, async (args) => {
      const condition = conditionByKind[args.kind];
      if (condition === undefined) return undefined;
      const alwaysRuns = args.kind === "import-statement";
      const failed = (problem: string) =>
        alwaysRuns ? { errors: [{ text: problem }] } : undefined;
      const mapped = packageImport(read, args.importer, args.path, [
        condition,
        "production",
        ...(build.initialOptions.conditions ?? []),
      ]);
      if ("problem" in mapped) return failed(mapped.problem);
      const manifest = mapped.root === "" ? "package.json" : `${mapped.root}/package.json`;
      const found = await build.resolve(mapped.target, {
        kind: args.kind,
        importer: manifest,
        namespace: args.namespace,
        resolveDir: `/${mapped.root}`,
        pluginData: args.pluginData,
        with: args.with,
      });
      const local = mapped.target.startsWith("./");
      if (found.errors.length > 0)
        return alwaysRuns || !(local || runtimeModule.test(mapped.target))
          ? { errors: found.errors }
          : undefined;
      if (found.external && found.path === mapped.target && local)
        return failed(
          `"${args.path}" in the imports of ${manifest} points to "${mapped.target}", which is not a file of the package.`,
        );
      return {
        path: found.path,
        namespace: found.namespace,
        external: found.external,
        sideEffects: found.sideEffects,
        suffix: found.suffix,
        pluginData: found.pluginData,
        warnings: found.warnings,
      };
    });
  },
});
