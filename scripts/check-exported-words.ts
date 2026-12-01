import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const listed = (file: string) =>
  readFileSync(join(root, file), "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
const excluded = listed("scripts/export-public.exclude").map((pattern) => new RegExp(pattern, "u"));
const words = listed("scripts/export-public.words").map((pattern) => new RegExp(pattern, "u"));
const allowed = new Set(listed("scripts/export-public.allowed"));
const tracked = (
  process.argv[2] === undefined
    ? execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0")
    : readFileSync(process.argv[2], "utf8").split("\n")
).filter((file) => file !== "");
const exported = tracked.filter((file) => !excluded.some((pattern) => pattern.test(file)));

const problems: Array<string> = [];
for (const file of exported) {
  if (allowed.has(file)) continue;
  const bytes = readFileSync(join(root, file));
  if (bytes.includes(0)) continue;
  bytes
    .toString("utf8")
    .split("\n")
    .forEach((line, index) => {
      for (const word of words)
        if (word.test(line)) problems.push(`${file}:${index + 1}: ${word.source}`);
    });
}
for (const file of allowed)
  if (!exported.includes(file))
    problems.push(`${file} is in scripts/export-public.allowed but is not exported`);
if (problems.length > 0) {
  console.error(
    [
      "Files the public export publishes hold words kept out of it (scripts/export-public.words). Say it as a fact about the product, or, where the word is the product's own, list the file in scripts/export-public.allowed:",
      ...problems.map((problem) => `  ${problem}`),
    ].join("\n"),
  );
  process.exit(1);
}
console.log(
  `None of the ${exported.length} files the public export publishes holds a kept-out word (${allowed.size} listed where the word is the product's).`,
);
