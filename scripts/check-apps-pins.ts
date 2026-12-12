import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const version = (
  JSON.parse(readFileSync("packages/apps-next/package.json", "utf8")) as { version: string }
).version;
const pin = /["']?apps["']?\s*:\s*["'](2\.\d+\.\d+-next\.\d+)["']/gu;
const files = execFileSync("git", ["ls-files", "packages/apps-next"], { encoding: "utf8" })
  .split("\n")
  .filter(
    (file) =>
      existsSync(file) &&
      /\.(ts|tsx|json)$/u.test(file) &&
      file !== "packages/apps-next/package.json",
  );

const stale: Array<string> = [];
for (const file of files) {
  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((line, index) => {
    for (const match of line.matchAll(pin))
      if (match[1] !== version) stale.push(`${file}:${index + 1} pins apps ${match[1]}`);
  });
}
if (stale.length > 0) {
  console.error(
    `Every new-format app in the scenarios and test apps pins apps ${version}, the version packages/apps-next/package.json names and every host runs:\n${stale.join("\n")}`,
  );
  process.exit(1);
}
console.log(`Every new-format app pins apps ${version} (${files.length} files read).`);
