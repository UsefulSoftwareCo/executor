import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
export const repositoryRoot = root;
export const isInRepository = (path: string) => existsSync(join(root, path));
export const appsNextRoot = "packages/apps-next";

const code = /\.(?:[cm]?ts|tsx|mjs)$/u;
const loadable = /\.(?:[cm]?ts|tsx|mjs|json)$/u;
const named = /(?:from\s*|import\s*\(?\s*)["'](\.{1,2}\/[^"']+)["']/gu;

const codeFilesIn = (directory: string): ReadonlyArray<string> =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : codeFilesIn(path);
    return code.test(entry.name) ? [path] : [];
  });

const loadedFrom = (entries: ReadonlyArray<string>): ReadonlyArray<string> => {
  const queue = [...entries];
  const seen = new Set(queue);
  for (let file = queue.pop(); file !== undefined; file = queue.pop())
    for (const [, specifier] of readFileSync(file, "utf8").matchAll(named)) {
      const target = resolve(dirname(file), specifier ?? "");
      if (seen.has(target) || !loadable.test(target) || !existsSync(target)) continue;
      seen.add(target);
      queue.push(target);
    }
  return [...seen].map((file) => relative(root, file)).toSorted();
};

export const outsideFilesOf = (directory: string): ReadonlyArray<string> =>
  loadedFrom(codeFilesIn(join(root, directory))).filter(
    (file) => !file.startsWith(`${directory}/`),
  );

export const filesLoadedBy = (
  places: ReadonlyArray<string>,
  counts: (file: string) => boolean,
): ReadonlyArray<string> =>
  loadedFrom(
    places
      .flatMap((place) => (code.test(place) ? [join(root, place)] : codeFilesIn(join(root, place))))
      .filter((file) => counts(relative(root, file))),
  );
