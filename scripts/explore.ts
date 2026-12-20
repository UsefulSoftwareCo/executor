import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const vitest = fileURLToPath(new URL("../node_modules/vitest/vitest.mjs", import.meta.url));
const args = process.argv.slice(2);

const usage = `Usage:
  bun run explore [--seconds 600] [--scale 10] [--from 1] <test files...>
      Runs the property tests with fresh seeds (from, from+1, ...) and runs scaled by --scale,
      until the time budget is spent. Findings go to .lab/explore/<run>/; a summary groups them.
  bun run explore --replay <finding.json>
      Replays one finding: the same property, seed and shrink path, then prints the result.`;

const option = (name: string, fallback: number) => {
  const position = args.indexOf(name);
  if (position === -1) return fallback;
  const value = args[position + 1];
  args.splice(position, 2);
  if (value === undefined || !/^\d+$/u.test(value)) {
    process.stderr.write(`${name} needs a non-negative integer.\n${usage}\n`);
    process.exit(2);
  }
  return Number(value);
};

const run = (files: ReadonlyArray<string>, env: Readonly<Record<string, string>>) =>
  spawnSync(process.execPath, [vitest, "run", ...files], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, CI: "true", ...env },
  });

interface Finding {
  readonly file: string;
  readonly test: string;
  readonly mode: string;
  readonly seed: number | string;
  readonly runs: number;
  readonly shrinks: number;
  readonly violation: string;
  readonly signature: string;
  readonly replay: string;
  readonly input: unknown;
}

const replayIndex = args.indexOf("--replay");
if (replayIndex !== -1) {
  const path = args[replayIndex + 1];
  if (path === undefined || !existsSync(path)) {
    process.stderr.write(`--replay needs a finding file.\n${usage}\n`);
    process.exit(2);
  }
  const finding: Finding = JSON.parse(readFileSync(path, "utf8"));
  const result = run([relative(root, finding.file)], {
    LAB_PROPERTY_MODE: "replay",
    LAB_REPLAY: JSON.stringify(finding.replay === "" ? {} : { [finding.test]: finding.replay }),
    LAB_RESULTS_DIR: join(".lab", "replay"),
    LAB_BREAK_TEST: finding.test,
  });
  process.exit(result.status ?? 1);
}

const seconds = option("--seconds", 600);
const scale = option("--scale", 10);
const from = option("--from", 1);
const files = args;
if (files.length === 0) {
  process.stderr.write(`${usage}\n`);
  process.exit(2);
}

const started = Date.now();
const directory = join(root, ".lab", "explore", `from-${from}-scale-${scale}`);
mkdirSync(directory, { recursive: true });
const explored: Array<{ readonly seed: number; readonly seconds: number; readonly exit: number }> =
  [];
for (let seed = from; (Date.now() - started) / 1000 < seconds; seed++) {
  const began = Date.now();
  const result = run(files, {
    LAB_PROPERTY_MODE: "explore",
    LAB_EXPLORE_SEED: String(seed),
    LAB_EXPLORE_SCALE: String(scale),
    LAB_RESULTS_DIR: join(directory, `seed-${seed}`),
  });
  explored.push({ seed, seconds: (Date.now() - began) / 1000, exit: result.status ?? 1 });
}

const findings: Array<Finding> = [];
for (const entry of readdirSync(directory)) {
  const properties = join(directory, entry, "properties");
  if (!existsSync(properties)) continue;
  for (const file of readdirSync(properties))
    findings.push(JSON.parse(readFileSync(join(properties, file), "utf8")));
}
const groups = new Map<string, Array<Finding>>();
for (const finding of findings) {
  const key = `${finding.test} | ${finding.signature}`;
  groups.set(key, [...(groups.get(key) ?? []), finding]);
}
const summary = {
  files,
  scale,
  seconds: (Date.now() - started) / 1000,
  explored,
  distinct: [...groups.values()].map((group) => {
    const smallest = [...group].sort(
      (a, b) => JSON.stringify(a.input).length - JSON.stringify(b.input).length,
    )[0];
    return { count: group.length, ...smallest };
  }),
};
writeFileSync(join(directory, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
process.stdout.write(
  `explore: ${explored.length} seed(s) in ${summary.seconds.toFixed(0)} s, ${findings.length} finding(s), ${groups.size} distinct. Summary: ${relative(root, join(directory, "summary.json"))}\n`,
);
