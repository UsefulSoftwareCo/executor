import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { SurfaceFile } from "../../contracts/surface.ts";

const listFiles = (directory: string): Array<string> =>
  existsSync(directory)
    ? readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory()
          ? listFiles(join(directory, entry.name))
          : [join(directory, entry.name)],
      )
    : [];

export const textFile = (
  path: string,
  header: ReadonlyArray<string>,
  lines: ReadonlyArray<string>,
): SurfaceFile => ({
  path,
  contents: `${[...header.map((line) => `# ${line}`), ...lines].join("\n")}\n`,
});

export const compareSurface = (root: string, files: ReadonlyArray<SurfaceFile>) => {
  const directory = join(root, "surface");
  const expected = new Map(files.map((file) => [file.path, file.contents]));
  const stale: Array<string> = [];
  for (const [path, contents] of expected) {
    const absolute = join(directory, path);
    if (!existsSync(absolute) || readFileSync(absolute, "utf8") !== contents)
      stale.push(`surface/${path}${existsSync(absolute) ? "" : " (missing)"}`);
  }
  for (const absolute of listFiles(directory)) {
    const path = relative(directory, absolute);
    if (!expected.has(path)) stale.push(`surface/${path} (no longer generated)`);
  }
  return stale.sort();
};

export const writeSurface = (root: string, files: ReadonlyArray<SurfaceFile>) => {
  const directory = join(root, "surface");
  const expected = new Set(files.map((file) => file.path));
  for (const absolute of listFiles(directory))
    if (!expected.has(relative(directory, absolute))) rmSync(absolute);
  for (const file of files) {
    const absolute = join(directory, file.path);
    mkdirSync(dirname(absolute), { recursive: true });
    if (!existsSync(absolute) || readFileSync(absolute, "utf8") !== file.contents)
      writeFileSync(absolute, file.contents);
  }
};
