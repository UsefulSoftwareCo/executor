import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const productDirectories = ["apps/", "packages/"];

const location = (frame: string) => {
  const match = /\(?((?:file:\/\/)?\/[^():]+):(\d+):(\d+)\)?$/.exec(frame.trim());
  if (match === null) return undefined;
  const file = match[1]!.startsWith("file://") ? fileURLToPath(match[1]!) : match[1]!;
  return { file, line: match[2]!, column: match[3]! };
};

export const productFrames = (stack: string | undefined) =>
  (stack ?? "")
    .split("\n")
    .slice(1)
    .flatMap((frame) => {
      const found = location(frame);
      if (found === undefined || !found.file.startsWith(root)) return [];
      const relative = found.file.slice(root.length);
      if (relative.includes("node_modules/") || relative.includes("/test/")) return [];
      if (!productDirectories.some((directory) => relative.startsWith(directory))) return [];
      return [`${relative}:${found.line}:${found.column}`];
    });

export const testFrames = (stack: string | undefined) =>
  (stack ?? "")
    .split("\n")
    .slice(1)
    .flatMap((frame) => {
      const found = location(frame);
      if (found === undefined || !found.file.startsWith(root)) return [];
      const relative = found.file.slice(root.length);
      if (relative.includes("node_modules/")) return [];
      return /(?:^|\/)test\/.*\.(?:test|journey)\.tsx?$/.test(relative)
        ? [`${relative}:${found.line}:${found.column}`]
        : [];
    });

export const repositoryRoot = root;
