import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const usage =
  "usage: node scripts/releases/page-build-smoke.ts <bun executable> [--be-bun] [--registry <url>]";
const [bun, ...flags] = process.argv.slice(2);
if (bun === undefined) {
  console.error(usage);
  process.exit(2);
}
const beBun = flags.includes("--be-bun");
const registry = flags.includes("--registry") ? flags[flags.indexOf("--registry") + 1] : undefined;

const root = path.resolve(import.meta.dirname, "../..");
const example = path.join(root, "packages/apps-next/example");
const appsPackage = path.join(root, "packages/apps-next");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "executor-page-smoke-"));

const copy = (from: string, to: string) =>
  fs.cpSync(from, to, {
    recursive: true,
    filter: (source) => !source.split(path.sep).includes("node_modules"),
  });

const manifest = JSON.parse(fs.readFileSync(path.join(example, "package.json"), "utf8")) as {
  dependencies: Record<string, string>;
};
delete manifest.dependencies.apps;
fs.writeFileSync(path.join(work, "package.json"), JSON.stringify(manifest));
copy(path.join(example, "api.ts"), path.join(work, "api.ts"));
copy(path.join(example, "ui"), path.join(work, "ui"));

const env = {
  PATH: "",
  HOME: path.join(work, ".home"),
  BUN_INSTALL_CACHE_DIR: path.join(work, ".cache"),
  NO_COLOR: "1",
  CI: "1",
  ...(beBun ? { BUN_BE_BUN: "1" } : {}),
  ...(registry === undefined ? {} : { BUN_CONFIG_REGISTRY: registry }),
};
fs.mkdirSync(env.HOME, { recursive: true });

const run = (label: string, args: ReadonlyArray<string>, cwd: string) => {
  const started = performance.now();
  const result = spawnSync(bun, args, { cwd, env, encoding: "utf8" });
  const seconds = ((performance.now() - started) / 1000).toFixed(2);
  if (result.status !== 0) {
    console.error(`${label} failed (exit ${result.status}, ${seconds}s):`);
    console.error(`${result.stdout ?? ""}${result.stderr ?? ""}${result.error?.message ?? ""}`);
    process.exit(1);
  }
  console.log(`${label}: ${seconds}s`);
};

run("install", ["install", "--ignore-scripts", "--no-progress"], work);
if (!fs.existsSync(path.join(work, "node_modules/vite/bin/vite.js"))) {
  console.error(
    `${bun} exited 0 but installed nothing: it did not act as Bun.${beBun ? " A release executable ignores BUN_BE_BUN (scripts/releases/bun-runtime/README.md)." : ""}`,
  );
  process.exit(1);
}
const injected = path.join(work, "node_modules/apps");
fs.mkdirSync(injected, { recursive: true });
copy(path.join(appsPackage, "package.json"), path.join(injected, "package.json"));
copy(path.join(appsPackage, "src"), path.join(injected, "src"));
const output = path.join(work, "out");
run(
  "vite build",
  ["--bun", path.join(work, "node_modules/vite/bin/vite.js"), "build", "--outDir", output],
  path.join(work, "ui"),
);

const assets = fs.readdirSync(path.join(output, "assets"));
const script = assets.find((name) => name.endsWith(".js"));
const built =
  fs.existsSync(path.join(output, "index.html")) &&
  script !== undefined &&
  fs.readFileSync(path.join(output, "assets", script), "utf8").includes("/_executor/changes");
if (!built) {
  console.error(`The page in ${output} is not the example's: ${assets.join(", ")}`);
  process.exit(1);
}
fs.rmSync(work, { recursive: true, force: true });
console.log(
  `PASS: the example's page built with ${bun}${beBun ? " as BUN_BE_BUN" : ""}, PATH empty`,
);
