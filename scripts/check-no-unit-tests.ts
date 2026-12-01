import { execFileSync } from "node:child_process";

const test = /(^|\/)(__tests__\/|test\/|[^/]+\.(test|spec|test-d)\.[cm]?[jt]sx?$)/;

// external: the example, the template, the skill's samples and the test apps are author code, and an author's app carries its own tests (apps/testing).
const authorsOwnTests = (file: string) =>
  file.startsWith("packages/apps-next/example/") ||
  file.startsWith("packages/apps-next/template/") ||
  file.startsWith("packages/apps-next/skills/app-authoring/samples/") ||
  file.startsWith("packages/apps-next/test-apps/");

const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
  encoding: "utf8",
})
  .split("\n")
  .filter((file) => test.test(file) && !file.startsWith("e2e/") && !authorsOwnTests(file));

if (files.length) {
  console.error("Tests belong only in e2e/. Write an E2E scenario instead (see e2e/README.md):");
  for (const file of files) console.error(`  ${file}`);
  process.exit(1);
}
console.log("No tests outside e2e/.");
