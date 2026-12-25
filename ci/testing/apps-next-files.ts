import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
export const appsNextRoot = "packages/apps-next";

const code = /\.(?:[cm]?ts|tsx|mjs)$/u;
const named = /(?:from\s*|import\s*\(?\s*)["'](\.{1,2}\/[^"']+)["']/gu;

const codeFilesIn = (directory: string): ReadonlyArray<string> =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : codeFilesIn(path);
    return code.test(entry.name) ? [path] : [];
  });

export const outsideFilesOf = (directory: string): ReadonlyArray<string> => {
  const queue = [...codeFilesIn(join(root, directory))];
  const seen = new Set(queue);
  for (let file = queue.pop(); file !== undefined; file = queue.pop())
    for (const [, specifier] of readFileSync(file, "utf8").matchAll(named)) {
      const target = resolve(dirname(file), specifier ?? "");
      if (seen.has(target) || !code.test(target) || !existsSync(target)) continue;
      seen.add(target);
      queue.push(target);
    }
  return [...seen]
    .map((file) => relative(root, file))
    .filter((file) => !file.startsWith(`${directory}/`))
    .toSorted();
};
