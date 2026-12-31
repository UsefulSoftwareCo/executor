import { spawn } from "node:child_process";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, sep } from "node:path";
import ts from "typescript-5";
import type { Project } from "../../../../scripts/typecheck-projects.ts";
import { treeName, type Reads } from "./results.ts";

const compiler = (root: string) => {
  const command = realpathSync(join(root, "node_modules/tsc-rs/package.json"));
  const platform = `@tsc-rs/${process.platform}-${process.arch}`;
  const native = dirname(createRequire(command).resolve(`${platform}/package.json`));
  return [
    command,
    ...["bin", "lib"].flatMap((name) => allFiles(join(dirname(command), name))),
    join(native, "package.json"),
    join(native, "lib", process.platform === "win32" ? "tsc.exe" : "tsc"),
  ];
};

const configs = (config: string) => {
  const files = new Set<string>();
  const absent = new Set<string>();
  const readFile = (path: string) => {
    files.add(path);
    return ts.sys.readFile(path);
  };
  const parsed = ts.readConfigFile(config, readFile);
  const { raw, options } = ts.parseJsonConfigFileContent(
    parsed.config,
    { ...ts.sys, readFile, readDirectory: () => [] },
    dirname(config),
    undefined,
    config,
  );
  const include: ReadonlyArray<string> = raw?.include ?? ["**/*"];
  const exclude: ReadonlyArray<string> = raw?.exclude ?? [];
  const withoutDist = exclude.some((pattern) => pattern.endsWith("**/dist"))
    ? "everywhere"
    : exclude.includes("dist")
      ? "on top"
      : "no";
  const trees = new Set<string>();
  for (const pattern of include) {
    const parts = pattern.split("/");
    const wild = parts.findIndex((part) => /[*?]/u.test(part));
    const at = join(dirname(config), ...(wild === -1 ? parts : parts.slice(0, wild)));
    if (wild === -1 && /\.[cm]?[jt]sx?$/u.test(pattern)) {
      if (!existsSync(at)) absent.add(at);
    } else trees.add(at);
  }
  const javascript = options.allowJs ?? options.checkJs ?? false;
  return { files, absent, trees, withoutDist, javascript } as const;
};

const allFiles = (directory: string): ReadonlyArray<string> =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules") return [];
    const path = join(directory, entry.name);
    return entry.isDirectory() ? allFiles(path) : [path];
  });

const loadedFile =
  /was successfully resolved to '([^'\n]+)'|^Found 'package\.json' at '([^'\n]+)'|^(\/[^\n]+|[A-Za-z]:[\\/][^\n]+)$/gmu;

const loaded = async (project: Project) => {
  const files = new Set<string>();
  const program = new Set<string>();
  const child = spawn(
    "tsc-rs",
    ["--noEmit", "--listFilesOnly", "--traceResolution", "-p", project.path],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const ended = new Promise<number | null>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  });
  let rest = "";
  const take = (text: string) => {
    for (const [, resolved, manifest, listed] of text.matchAll(loadedFile)) {
      const file = resolved ?? manifest ?? listed;
      if (file !== undefined) files.add(file);
      if (listed !== undefined) program.add(listed);
    }
  };
  child.stdout.setEncoding("utf8");
  for await (const chunk of child.stdout) {
    const text = rest + String(chunk);
    const end = text.lastIndexOf("\n") + 1;
    take(text.slice(0, end));
    rest = text.slice(end);
  }
  take(rest);
  const code = await ended;
  if (code !== 0) throw new Error(`listing the files of ${project.path} ended with ${code}`);
  return { files, program };
};

export const typecheckReads = async (
  root: string,
  project: Project,
  checked: ReadonlySet<string>,
): Promise<Reads | string> => {
  const at = join(root, project.path);
  const config = at.endsWith(".json") ? at : join(at, "tsconfig.json");
  const read = configs(config);
  const { copied } = project;
  const { files, program } = await loaded(project);
  const other =
    [...checked].find((file) => !program.has(file)) ??
    [...program].find((file) => !checked.has(file));
  if (other !== undefined) return `${relative(root, other)} came or went while it ran`;
  const own = (path: string) =>
    copied !== undefined && `${path}${sep}`.startsWith(`${join(root, copied.to)}${sep}`);
  return {
    files: [
      ...compiler(root),
      ...files,
      ...read.files,
      ...(project.reads ?? []).map((name) => join(root, name)),
      ...(copied?.from ?? []).flatMap((name) => allFiles(join(root, name))),
    ],
    absent: read.absent,
    settings: [],
    trees: [
      ...[...read.trees]
        .filter((path) => !own(path))
        .map((path) =>
          treeName({
            path: relative(root, path),
            withoutDist:
              read.withoutDist === "on top" && path !== dirname(config) ? "no" : read.withoutDist,
            javascript: read.javascript,
          }),
        ),
      ...(copied?.from ?? []).map((path) =>
        treeName({ path, withoutDist: "no", javascript: read.javascript }),
      ),
    ],
    derived: copied === undefined ? [] : [`${copied.to}/`],
  };
};
