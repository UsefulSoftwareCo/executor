import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const usage =
  "Usage: node ci/scripts/journey-browser.ts present | install\n  present: check that the Chromium headless shell the pinned Playwright names is on this machine, fetching nothing\n  install: fetch it once with the pinned Playwright, then check it\n";
const mode = process.argv[2];
if (mode !== "present" && mode !== "install") {
  process.stderr.write(usage);
  process.exit(2);
}
const fail = (message: string): never => {
  process.stderr.write(`journey browser: ${message}\n`);
  process.exit(1);
};

const manifest = JSON.parse(
  readFileSync(join(import.meta.dirname, "..", "..", "package.json"), "utf8"),
) as { readonly devDependencies?: Readonly<Record<string, string>> };
const version = manifest.devDependencies?.playwright ?? fail("package.json pins no playwright");
const browsers = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), ".cache", "ms-playwright");

const run = (command: string, args: ReadonlyArray<string>) => {
  const result = spawnSync(command, args, { stdio: ["ignore", "ignore", "inherit"] });
  if (result.status !== 0) fail(`${command} ${args.join(" ")} exited ${result.status}`);
};

if (mode === "install")
  run("npx", ["--yes", `playwright@${version}`, "install", "chromium-headless-shell"]);

const installed = (existsSync(browsers) ? readdirSync(browsers) : []).filter(
  (name) =>
    name.startsWith("chromium_headless_shell-") &&
    existsSync(join(browsers, name, "INSTALLATION_COMPLETE")) &&
    existsSync(join(browsers, name, "chrome-headless-shell-linux64", "chrome-headless-shell")),
);
if (installed.length !== 1)
  fail(
    `expected the one headless shell Playwright ${version} installs in ${browsers}, found ${installed.length === 0 ? "none" : installed.join(", ")}${mode === "present" ? "; the cache restored for this version does not hold it" : ""}`,
  );
const shell = join(
  browsers,
  installed[0]!,
  "chrome-headless-shell-linux64",
  "chrome-headless-shell",
);
const libraries = spawnSync("ldd", [shell], { encoding: "utf8" });
if (libraries.stdout.includes("not found")) {
  process.stdout.write(
    `journey browser: this runner lacks libraries ${installed[0]} needs; installing them with Playwright ${version}, which fetches\n`,
  );
  run("sudo", [
    "env",
    `PATH=${process.env.PATH ?? ""}`,
    "npx",
    "--yes",
    `playwright@${version}`,
    "install-deps",
    "chromium-headless-shell",
  ]);
}
process.stdout.write(
  `journey browser: ${installed[0]} for Playwright ${version} ${mode === "present" ? "from the cache, nothing fetched" : "fetched"}\n`,
);
