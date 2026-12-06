import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

const documented = [
  "AGENTS.md",
  "README.md",
  "DEVELOPMENT.md",
  "RELEASING.md",
  "CONTEXT.md",
  "SECURITY.md",
  ":(glob)notes/**/*.md",
  ":(glob).agents/**/*.md",
  ":(glob)journeys/**/README.md",
  ":(glob)lab/**/README.md",
  ":(glob)policy/**/README.md",
  ":(glob)ci/**/README.md",
  ":(glob)surface/**/README.md",
  ":(glob)scripts/**/README.md",
  ":(glob)apps/**/README.md",
  ":(glob)packages/**/README.md",
  ":(glob)packages/**/docs/**/*.md",
  "packages/apps-host/HOSTING-APPROVALS.md",
  "packages/apps-host/page-build-sandboxes.md",
  "packages/apps-next/skills/NOTES.md",
];

const git = (args: ReadonlyArray<string>) => {
  const result = spawnSync("git", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (result.status !== 0) {
    console.error(`git ${args.join(" ")} failed: ${result.error?.message ?? result.stderr}`);
    process.exit(2);
  }
  return result.stdout.split("\0").filter((entry) => entry !== "");
};

const tracked = new Set<string>();
for (const file of git(["ls-files", "-z", "--cached", "--others", "--exclude-standard"])) {
  const parts = file.split("/");
  for (let depth = 1; depth <= parts.length; depth += 1)
    tracked.add(parts.slice(0, depth).join("/"));
}
const topLevel = new Set([...tracked].filter((entry) => !entry.includes("/")));

const scriptsOf = (directory: string): ReadonlySet<string> | undefined => {
  const manifest = join(directory, "package.json");
  if (!existsSync(manifest)) return undefined;
  const parsed = JSON.parse(readFileSync(manifest, "utf8")) as {
    readonly scripts?: Readonly<Record<string, string>>;
  };
  return new Set(Object.keys(parsed.scripts ?? {}));
};

const rootScripts = scriptsOf(".") ?? new Set<string>();

const packageExports = new Map<string, ReadonlySet<string>>();
for (const manifest of git(["ls-files", "-z", "--", ":(glob)**/package.json"])) {
  const parsed = JSON.parse(readFileSync(manifest, "utf8")) as {
    readonly name?: string;
    readonly exports?: unknown;
  };
  if (parsed.name === undefined || !topLevel.has(parsed.name)) continue;
  const exported =
    typeof parsed.exports === "object" && parsed.exports !== null
      ? Object.keys(parsed.exports).map((key) => key.replace(/^\.\/?/u, ""))
      : [];
  const existing = packageExports.get(parsed.name) ?? new Set<string>();
  packageExports.set(parsed.name, new Set([...existing, ...exported]));
}

const ciHelp = spawnSync(process.execPath, ["ci/src/cli.ts", "--help"], { encoding: "utf8" });
const ciTools = new Set(
  ciHelp.status === 0
    ? ciHelp.stdout.split("\n").flatMap((line) => /^ {2}([a-z][a-z-]*) {2,}/u.exec(line)?.[1] ?? [])
    : [],
);

const slug = (heading: string) =>
  heading
    .trim()
    .toLowerCase()
    .replace(/`/gu, "")
    .replace(/[^\p{L}\p{N} _-]/gu, "")
    .replace(/ /gu, "-");

const anchorsOf = (file: string): ReadonlySet<string> => {
  const seen = new Map<string, number>();
  const anchors = new Set<string>();
  let fenced = false;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (/^\s*(?:```|~~~)/u.test(line)) fenced = !fenced;
    const heading = fenced ? null : /^#{1,6} (.+?)#*\s*$/u.exec(line);
    if (heading === null) continue;
    const base = slug(heading[1] ?? "");
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    anchors.add(count === 0 ? base : `${base}-${count}`);
  }
  return anchors;
};

const placeholder = /[<>*{}$]|\.\.\./u;
const trailing = /[.,;:)]+$/u;

type Problem = { readonly file: string; readonly line: number; readonly message: string };
const problems: Array<Problem> = [];

const checkPath = (file: string, line: number, raw: string) => {
  const path = raw.replace(/:\d+(?:-\d+)?$/u, "").replace(/\/$/u, "");
  if (
    path === "" ||
    placeholder.test(path) ||
    path.startsWith("-") ||
    /(?:^|\/)(?:dist|node_modules)(?:\/|$)/u.test(path)
  )
    return;
  const first = path.split("/")[0] ?? "";
  if (!topLevel.has(first) || (!path.includes("/") && !/\.\w+$/u.test(path))) return;
  if (tracked.has(path)) return;
  const exported = packageExports.get(first);
  if (exported?.has(path.slice(first.length + 1)) === true) return;
  problems.push({
    file,
    line,
    message: `names ${path}, which is not a file in the repository${exported === undefined ? "" : ` nor an export of the ${first} package`}`,
  });
};

const checkLink = (file: string, line: number, target: string) => {
  if (/^[a-z][a-z0-9+.-]*:/iu.test(target) || target.startsWith("//")) return;
  const [pathPart = "", anchor] = target.split("#");
  const path =
    pathPart === "" ? file : normalize(join(dirname(file), decodeURIComponent(pathPart)));
  if (path.startsWith("..") || path.startsWith("/")) {
    problems.push({ file, line, message: `links to ${target}, outside the repository` });
    return;
  }
  const resolved = path.replace(/\/$/u, "");
  if (!tracked.has(resolved)) {
    problems.push({ file, line, message: `links to ${target}, which is not in the repository` });
    return;
  }
  if (anchor !== undefined && anchor !== "" && resolved.endsWith(".md")) {
    if (!anchorsOf(resolved).has(anchor))
      problems.push({
        file,
        line,
        message: `links to ${target}, but ${resolved} has no such heading`,
      });
  }
};

const checkCommand = (file: string, line: number, text: string) => {
  for (const match of text.matchAll(
    /\bbun run (--cwd[ =](\S+) )?([^\s`'"]+)(?: +([^\s`'"]+))?/gu,
  )) {
    const directory = match[2];
    const script = (match[3] ?? "").replace(trailing, "");
    if (script === "" || script.startsWith("-") || placeholder.test(script)) continue;
    if (script.includes("/") || /\.[cm]?[jt]s$/u.test(script)) {
      checkPath(file, line, script);
      continue;
    }
    const localScripts = directory === undefined ? scriptsOf(dirname(file)) : undefined;
    const scripts =
      directory === undefined
        ? localScripts === undefined
          ? rootScripts
          : new Set([...rootScripts, ...localScripts])
        : scriptsOf(directory);
    if (scripts === undefined) {
      problems.push({
        file,
        line,
        message: `runs a script in ${directory}, which has no package.json`,
      });
      continue;
    }
    if (!scripts.has(script)) {
      problems.push({
        file,
        line,
        message: `runs bun run ${directory === undefined ? "" : `--cwd ${directory} `}${script}, which is not a script in ${directory ?? "the root"} package.json`,
      });
      continue;
    }
    const tool = (match[4] ?? "").replace(trailing, "");
    if (
      directory === undefined &&
      script === "ci" &&
      /^[a-z][a-z-]*$/u.test(tool) &&
      !ciTools.has(tool)
    )
      problems.push({
        file,
        line,
        message: `runs bun run ci ${tool}, which bun run ci --help does not list`,
      });
  }
};

for (const file of git(["ls-files", "-z", "--", ...documented])) {
  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((text, index) => {
    const line = index + 1;
    checkCommand(file, line, text);
    for (const span of text.matchAll(/`([^`]+)`/gu))
      for (const word of (span[1] ?? "").split(/\s+/u)) checkPath(file, line, word);
    for (const link of text.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/gu))
      checkLink(file, line, link[1] ?? "");
  });
}

if (problems.length > 0) {
  console.error(
    "Documentation names things that do not exist. Fix each line, or the thing it names:",
  );
  for (const { file, line, message } of problems) console.error(`  ${file}:${line}: ${message}`);
  process.exit(1);
}
console.log("Every script, path, link and bun run ci tool the documentation names exists.");
