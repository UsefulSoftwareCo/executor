import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = resolve("packages/apps-next");
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly exports?: Readonly<Record<string, string>>;
  readonly executor?: {
    readonly subpathDependencies?: Readonly<Record<string, ReadonlyArray<string>>>;
  };
};
const core = new Set(["effect", "@effect/sql-sqlite-do"]);
const dependencies = Object.keys(manifest.dependencies ?? {});
const bySubpath = manifest.executor?.subpathDependencies ?? {};
const listed = new Map(
  Object.entries(bySubpath).flatMap(([subpath, names]) =>
    names.map((name) => [name, subpath] as const),
  ),
);
const problems: Array<string> = [];

for (const name of dependencies)
  if (!core.has(name) && !listed.has(name))
    problems.push(
      `${name} is a dependency of apps but no subpath in executor.subpathDependencies names it, so every app would install it`,
    );
for (const [name, subpath] of listed)
  if (!dependencies.includes(name))
    problems.push(`${name} is listed under ${subpath} but is not a dependency of apps`);

const packageOf = (specifier: string) =>
  specifier.startsWith("@")
    ? specifier.split("/").slice(0, 2).join("/")
    : (specifier.split("/")[0] ?? "");

const graph = (entry: string) => {
  const seen = new Set<string>();
  const packages = new Set<string>();
  const specifiers = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const text = readFileSync(file, "utf8")
      .replaceAll(/\/\*[\s\S]*?\*\//gu, "")
      .replaceAll(/^\s*\/\/.*$/gmu, "");
    for (const match of text.matchAll(
      /(?<!typeof\s)(?:from\s+|import\s*\(?\s*)["']([^"']+)["']/gu,
    )) {
      const specifier = match[1] ?? "";
      if (specifier.startsWith(".")) visit(resolve(dirname(file), specifier));
      else {
        packages.add(packageOf(specifier));
        specifiers.add(specifier);
      }
    }
  };
  visit(join(root, entry));
  return { packages, specifiers };
};

const entries = Object.entries(manifest.exports ?? {}).filter(
  ([subpath, file]) => !subpath.includes("*") && file.endsWith(".ts"),
);
for (const [subpath, file] of entries) {
  const reached = graph(file).packages;
  for (const name of reached) {
    const owner = listed.get(name);
    if (owner !== undefined && owner !== subpath)
      problems.push(
        `${subpath} (${file}) imports ${name}, which executor.subpathDependencies gives to ${owner}; an app importing only ${subpath} would not have it installed`,
      );
  }
}
for (const [subpath, names] of Object.entries(bySubpath)) {
  const file = manifest.exports?.[subpath];
  if (file === undefined) {
    problems.push(`executor.subpathDependencies names ${subpath}, which apps does not export`);
    continue;
  }
  const { packages: reached, specifiers } = graph(file);
  for (const specifier of specifiers)
    if (
      specifier.startsWith("@swagger-api/") ||
      (packageOf(specifier) === "swagger-client" &&
        specifier !== "swagger-client/es/execute/index.js")
    )
      problems.push(
        `${file} imports ${specifier} at run time; the host's shipped ${subpath} set covers only swagger-client/es/execute/index.js, because the rest of swagger-client reaches @swagger-api's elements/License.mjs, which worker-bundler's installer drops by its name`,
      );
  for (const name of names)
    if (!reached.has(name))
      problems.push(`${name} is listed under ${subpath}, but ${file} never imports it`);
}

if (problems.length > 0) {
  console.error(`apps' subpath dependencies do not match its code:\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
console.log(
  `apps' dependencies outside effect are each imported only by their subpath (${listed.size} packages under ${Object.keys(bySubpath).length} subpath)`,
);
