import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const usage =
  "Usage: node ci/scripts/desktop-machine.ts missing | prepare\n  missing: print the system packages the desktop journeys need (Xvfb and the libraries Electron links) that this machine has not installed; an installed package is never upgraded\n  prepare: after bun install, put Electron's pinned binary in place from electron_config_cache, check Xvfb and\n           Electron's libraries, and make the sandbox helper root-owned with mode 4755\n";

const packages = [
  "xvfb",
  "libasound2t64",
  "libatk1.0-0t64",
  "libatk-bridge2.0-0t64",
  "libatspi2.0-0t64",
  "libcairo2",
  "libcups2t64",
  "libdbus-1-3",
  "libexpat1",
  "libgbm1",
  "libglib2.0-0t64",
  "libgtk-3-0t64",
  "libnspr4",
  "libnss3",
  "libpango-1.0-0",
  "libudev1",
  "libx11-6",
  "libxcb1",
  "libxcomposite1",
  "libxdamage1",
  "libxext6",
  "libxfixes3",
  "libxkbcommon0",
  "libxrandr2",
];

const root = join(import.meta.dirname, "..", "..");
const desktop = join(root, "apps", "local", "desktop");
const started = performance.now();
const elapsed = () => `${((performance.now() - started) / 1000).toFixed(1)} s`;
const fail = (message: string): never => {
  process.stderr.write(`desktop machine: ${message}\n`);
  process.exit(1);
};

const mode = process.argv[2];
if (mode === "missing") {
  const installed = (name: string) =>
    spawnSync("dpkg-query", ["-W", "-f", "${Status}", name], { encoding: "utf8" }).stdout ===
    "install ok installed";
  process.stdout.write(`${packages.filter((name) => !installed(name)).join(" ")}\n`);
  process.exit(0);
}
if (mode !== "prepare") {
  process.stderr.write(usage);
  process.exit(2);
}

const cache = process.env.electron_config_cache ?? fail("electron_config_cache is not set");
const version = (
  JSON.parse(readFileSync(join(desktop, "package.json"), "utf8")) as {
    readonly devDependencies?: Readonly<Record<string, string>>;
  }
).devDependencies?.electron;
if (version === undefined) fail("apps/local/desktop/package.json pins no electron");
const zip = `electron-v${version}-linux-${process.arch}.zip`;
const cached = spawnSync("find", [cache, "-name", zip], { encoding: "utf8" }).stdout.trim();
if (cached === "")
  process.stdout.write(
    `desktop machine: ${zip} is not in ${cache}; Electron's install script fetches it\n`,
  );

const install = spawnSync("node", ["node_modules/electron/install.js"], {
  cwd: desktop,
  stdio: ["ignore", "inherit", "inherit"],
  env: { ...process.env, electron_config_cache: cache },
});
if (install.status !== 0) fail(`Electron's install script exited ${install.status}`);
const binary = join(desktop, "node_modules", "electron", "dist", "electron");
if (!existsSync(binary)) fail(`Electron's install script left no binary at ${binary}`);
process.stdout.write(
  `desktop machine: Electron ${version} in place ${cached === "" ? "after a fetch" : "from the cache"} after ${elapsed()}\n`,
);

const xvfb = spawnSync("sh", ["-c", "command -v Xvfb"], { encoding: "utf8" });
if (xvfb.status !== 0)
  fail(`Xvfb is not on the PATH; the packages ${packages.join(" ")} were not installed`);
const libraries = spawnSync("ldd", [binary], { encoding: "utf8" }).stdout;
const missing = libraries
  .split("\n")
  .filter((line) => line.includes("not found"))
  .map((line) => line.trim().split(" ")[0]);
if (missing.length > 0) fail(`Electron ${version} lacks ${missing.join(", ")} on this machine`);

const sandbox = spawnSync("node", [join(desktop, "scripts", "sandbox.ts")], {
  cwd: root,
  stdio: ["ignore", "inherit", "inherit"],
});
if (sandbox.status !== 0) fail(`preparing the sandbox helper exited ${sandbox.status}`);
process.stdout.write(`desktop machine: ready after ${elapsed()}\n`);
