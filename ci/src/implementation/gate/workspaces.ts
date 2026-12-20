import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

type PackageJson = {
  readonly name?: string;
  readonly workspaces?: ReadonlyArray<string>;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
};

const readPackage = (file: string): PackageJson => JSON.parse(readFileSync(file, "utf8"));

export type WorkspaceGraph = {
  readonly directories: ReadonlyArray<string>;
  readonly closure: (roots: ReadonlyArray<string>) => ReadonlyArray<string>;
};

export const readWorkspaceGraph = (root: string): WorkspaceGraph => {
  const directories: Array<string> = [];
  const patterns = readPackage(join(root, "package.json")).workspaces ?? [];
  const excluded = new Set(
    patterns.filter((pattern) => pattern.startsWith("!")).map((pattern) => pattern.slice(1)),
  );
  for (const pattern of patterns.filter((entry) => !entry.startsWith("!"))) {
    if (!pattern.endsWith("/*")) {
      directories.push(pattern);
      continue;
    }
    const parent = pattern.slice(0, -2);
    for (const entry of readdirSync(join(root, parent)).toSorted())
      if (
        existsSync(join(root, parent, entry, "package.json")) &&
        !excluded.has(`${parent}/${entry}`)
      )
        directories.push(`${parent}/${entry}`);
  }
  const packages = new Map<string, { readonly directory: string; readonly json: PackageJson }>();
  for (const directory of directories) {
    const json = readPackage(join(root, directory, "package.json"));
    if (json.name !== undefined) packages.set(json.name, { directory, json });
  }
  const byDirectory = new Map([...packages.values()].map((entry) => [entry.directory, entry]));
  const closure = (roots: ReadonlyArray<string>) => {
    const seen = new Set<string>();
    const queue = roots.flatMap((directory) => {
      const entry = byDirectory.get(directory);
      return entry === undefined ? [] : [entry];
    });
    while (queue.length > 0) {
      const entry = queue.pop()!;
      if (seen.has(entry.directory)) continue;
      seen.add(entry.directory);
      const json = entry.json;
      for (const dependencies of [
        json.dependencies,
        json.devDependencies,
        json.peerDependencies,
        json.optionalDependencies,
      ])
        for (const name of Object.keys(dependencies ?? {})) {
          const found = packages.get(name);
          if (found !== undefined && !seen.has(found.directory)) queue.push(found);
        }
    }
    return [...seen].toSorted();
  };
  return { directories, closure };
};
