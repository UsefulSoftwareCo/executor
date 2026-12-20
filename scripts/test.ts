import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runWithoutNetwork } from "./no-network.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const args = process.argv.slice(2);

const forbidden = [
  { flag: /^--retry(?:=|$)/, why: "Retries are not allowed: a test that needs one is flaky." },
  { flag: /^--(?:no-)?sequence\.shuffle/, why: "Test order is always shuffled." },
  {
    flag: /^--(?:test-?timeout|hook-?timeout)(?:=|$)/,
    why: "Timeouts detect hangs and are fixed in vitest.config.ts.",
  },
  {
    flag: /^--(?:allow-?only|pass-?with-?no-?tests)/,
    why: "Focused tests and empty runs are not allowed.",
  },
  {
    flag: /^--(?:dangerously-?ignore-?unhandled-?errors)/,
    why: "Unhandled errors always fail the run.",
  },
];
for (const arg of args)
  for (const { flag, why } of forbidden)
    if (flag.test(arg.toLowerCase())) {
      process.stderr.write(`bun run test: ${arg} is refused. ${why}\n`);
      process.exit(2);
    }

if (process.env.LAB_BREAK_TEST !== undefined) {
  process.stderr.write(
    "LAB_BREAK_TEST runs one test and leaves the rest out; only bun run tests:break sets it.\n",
  );
  process.exit(2);
}

const bunfig = readFileSync(new URL("../bunfig.toml", import.meta.url), "utf8");
if (/^\s*retry\s*=/m.test(bunfig)) {
  process.stderr.write("bunfig.toml sets a test retry. Remove it: retries are not allowed.\n");
  process.exit(2);
}

const exploration = ["LAB_PROPERTY_MODE", "LAB_EXPLORE_SEED", "LAB_EXPLORE_SCALE", "LAB_REPLAY"];
const steering = exploration.filter((name) => process.env[name] !== undefined);
if (steering.length > 0) {
  process.stderr.write(
    `bun run test: ${steering.join(", ")} is refused. The gate runs every property with the seeds in its test file; explore or replay with \`bun run explore\`.\n`,
  );
  process.exit(2);
}

const update = args.includes("--update") || args.includes("-u");
const hosted = args.some((arg) => arg.includes("vitest.hosted.config.ts"));
process.exit(
  await runWithoutNetwork({
    suite: hosted ? "bun run test:hosted" : "bun run test",
    results: process.env.LAB_RESULTS_DIR ?? ".lab/results",
    containers: hosted,
    command: process.execPath,
    args: [
      fileURLToPath(new URL("../node_modules/vitest/vitest.mjs", import.meta.url)),
      "run",
      ...args,
    ],
    env: { ...process.env, ...(update ? {} : { CI: "true" }) },
    cwd: root,
  }),
);
