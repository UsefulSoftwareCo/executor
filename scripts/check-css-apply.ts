import { spawnSync } from "node:child_process";

const applyDirective = /@apply\b/u;

const stripCssComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//gu, "");

const grep = spawnSync(
  "git",
  ["grep", "-I", "-n", "-z", "-E", "@apply\\b", "--", "apps/**/*.css", "packages/**/*.css"],
  {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  },
);
if (grep.error || grep.status === null || grep.status > 1) {
  console.error(`git grep failed: ${grep.error?.message ?? grep.stderr}`);
  process.exit(2);
}

const found = grep.stdout
  .split("\n")
  .filter((line) => line !== "")
  .map((line) => {
    const [file = "", number = "", ...text] = line.split("\0");
    return { file, number, text: text.join("\0") };
  })
  .filter(({ text }) => applyDirective.test(stripCssComments(text)));

if (found.length > 0) {
  console.error(
    "CSS @apply wrappers are disallowed. Use Tailwind utilities directly beside markup or in cn/cva:",
  );
  for (const { file, number, text } of found) console.error(`  ${file}:${number}: ${text.trim()}`);
  process.exit(1);
}
console.log("No CSS @apply wrappers in apps/ or packages/.");
