import { spawnSync, type SpawnSyncOptions } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = fileURLToPath(new URL("../..", import.meta.url));

const { values } = parseArgs({
  options: {
    base: { type: "string" },
    out: { type: "string" },
    overlay: { type: "string", multiple: true, default: [] },
    patch: { type: "string", multiple: true, default: [] },
    retarget: { type: "string", multiple: true, default: [] },
  },
});

const fail = (message: string): never => {
  process.stderr.write(`journeys:base: ${message}\n`);
  process.exit(1);
};

const run = (command: string, args: ReadonlyArray<string>, options: SpawnSyncOptions = {}) => {
  const result = spawnSync(command, args, { encoding: "utf8", ...options });
  if (result.status !== 0)
    fail(
      `${command} ${args.join(" ")} exited ${result.status}:\n${String(result.stderr).slice(-2000)}`,
    );
  return String(result.stdout ?? "").trim();
};

const out = resolve(
  values.out ?? fail("--out <directory> is required: a scratch directory outside the checkout."),
);
const base = run("git", [
  "-C",
  root,
  "rev-parse",
  values.base ?? fail("--base <commit> is required."),
]);
const checkout = join(out, "checkout");
if (existsSync(out)) rmSync(out, { recursive: true, force: true });
mkdirSync(checkout, { recursive: true });

const timings: Record<string, number> = {};
const timed = (step: string, work: () => void) => {
  const started = performance.now();
  work();
  timings[step] = Math.round(performance.now() - started);
  process.stdout.write(`journeys:base: ${step} took ${(timings[step] / 1000).toFixed(1)} s\n`);
};

timed("extract", () => {
  const archive = spawnSync("git", ["-C", root, "archive", "--format=tar", base], {
    maxBuffer: 2 ** 31,
  });
  if (archive.status !== 0) fail(`git archive ${base} failed`);
  const unpacked = spawnSync("tar", ["-x", "-C", checkout], { input: archive.stdout });
  if (unpacked.status !== 0) fail("tar could not unpack the base");
});

const overlays = values.overlay.map((commit) => run("git", ["-C", root, "rev-parse", commit]));
timed("overlay", () => {
  for (const commit of overlays) {
    const patch = run("git", ["-C", root, "format-patch", "-1", "--stdout", commit]);
    const applied = spawnSync("git", ["apply", "-p1", "-"], {
      cwd: checkout,
      input: `${patch}\n`,
      encoding: "utf8",
    });
    if (applied.status !== 0)
      fail(`overlay ${commit} does not apply to ${base}:\n${applied.stderr}`);
  }
});

const retargets = values.retarget.map((entry) => {
  const [from, to] = entry.split("=");
  if (from === undefined || to === undefined || from === "" || to === "")
    fail(`--retarget takes <path in the patch>=<path in this checkout>, got ${entry}.`);
  return { from: from!, to: to! };
});
const retargeted = (text: string) =>
  retargets.reduce(
    (patch, { from, to }) =>
      patch
        .replaceAll(`diff --git a/${from} b/${from}`, `diff --git a/${to} b/${to}`)
        .replaceAll(`--- a/${from}\n`, `--- a/${to}\n`)
        .replaceAll(`+++ b/${from}\n`, `+++ b/${to}\n`),
    text,
  );
const patches = values.patch.map((file) => resolve(file));
timed("patch", () => {
  for (const file of patches) {
    const applied = spawnSync("git", ["apply", "-p1", "-"], {
      cwd: checkout,
      input: retargeted(readFileSync(file, "utf8")),
      encoding: "utf8",
    });
    if (applied.status !== 0) fail(`patch ${file} does not apply to ${base}:\n${applied.stderr}`);
  }
});

const steps: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
  ["install", ["install", "--frozen-lockfile"]],
  ["apps:build", ["run", "apps:build"]],
  ["telemetry:build", ["run", "telemetry:build"]],
  ["web:build", ["run", "web:build"]],
];
for (const [step, args] of steps)
  timed(step, () => run("bun", args, { cwd: checkout, stdio: ["ignore", "ignore", "pipe"] }));

writeFileSync(
  join(out, "base.json"),
  `${JSON.stringify({ base, overlays, patches, retargets, checkout, timings }, null, 2)}\n`,
);
process.stdout.write(
  `journeys:base: ${base.slice(0, 12)} is built in ${checkout}. Run its journeys with\n  bun run journeys --side before --product ${checkout} --commit ${base} --evidence <the head run's evidence directory>\n`,
);
