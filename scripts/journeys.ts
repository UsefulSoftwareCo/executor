import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  runSignInStoreVariable,
  signInStore,
  storeProbe,
} from "../lab/src/implementation/sign-in-store.ts";
import {
  type JourneyKind,
  measuredNeeds,
  memoryPlan,
  memoryShareVariable,
  withinShare,
} from "../lab/src/implementation/memory-plan.ts";
import { runWithoutNetwork } from "./no-network.ts";
import { memoryRefusalExitCode } from "../ci/src/contracts/admission.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

const forbidden = [
  { flag: /^--retry(?:=|$)/, why: "Retries are not allowed: a journey that needs one is flaky." },
  { flag: /^--(?:no-)?sequence\.shuffle/, why: "Journey order is always shuffled." },
  {
    flag: /^--(?:test-?timeout|hook-?timeout)(?:=|$)/,
    why: "Timeouts detect hangs and are fixed in vitest.journeys.config.ts.",
  },
  {
    flag: /^--(?:allow-?only|pass-?with-?no-?tests)/,
    why: "Focused journeys and empty runs are not allowed.",
  },
  {
    flag: /^--(?:dangerously-?ignore-?unhandled-?errors)/,
    why: "Unhandled errors always fail the run.",
  },
  {
    flag: /^--(?:max-?workers|pool|no-?isolate|isolate)(?:=|$)/,
    why: "Each journey runs isolated in its own fork; set the worker count with --workers.",
  },
];

const refuse = (message: string) => {
  process.stderr.write(`bun run journeys: ${message}\n`);
  process.exit(2);
};
const refuseForMemory = (message: string) => {
  process.stderr.write(`bun run journeys: ${message}\n`);
  process.exit(memoryRefusalExitCode);
};

const own = new Set([
  "--side",
  "--product",
  "--evidence",
  "--workers",
  "--commit",
  "--journey",
  "--time-scale",
]);
const values: Record<string, string | boolean> = {
  side: "after",
  product: root,
  evidence: join(tmpdir(), "executor-journeys", "latest"),
  workers: "2",
  commit: "",
  journey: "",
  "time-scale": "1",
  update: false,
  dirty: false,
};
const passed: Array<string> = [];
const input = process.argv.slice(2);
for (let index = 0; index < input.length; index += 1) {
  const arg = input[index]!;
  const [name, inline] = arg.split(/=(.*)/su);
  if (own.has(name!)) {
    const value = inline ?? input[(index += 1)];
    if (value === undefined) refuse(`${name} needs a value.`);
    values[name!.slice(2)] = value!;
  } else if (arg === "--update" || arg === "-u") values.update = true;
  else if (arg === "--dirty") values.dirty = true;
  else passed.push(arg);
}
for (const arg of passed)
  for (const { flag, why } of forbidden)
    if (flag.test(arg.toLowerCase())) refuse(`${arg} is refused. ${why}`);
if (values.side !== "after" && values.side !== "before")
  refuse(`--side must be after or before, got ${String(values.side)}.`);
if (values.side === "before" && values.update === true)
  refuse(
    "--update records head's accessibility trees and transcripts; it cannot run on the base side.",
  );
if (!/^[1-9]$/.test(String(values.workers))) refuse("--workers must be 1 to 9.");
const scale = Number(values["time-scale"]);
if (!Number.isInteger(scale) || scale < 1 || scale > 64)
  refuse(
    "--time-scale must be a whole number from 1 to 64: the factor the admission cell gives every hang limit.",
  );
if (scale !== 1)
  process.stderr.write(
    `journeys: every hang limit is ${scale} times its usual length (--time-scale ${scale}); nothing a journey asserts depends on it.\n`,
  );

const launched = process.env[runSignInStoreVariable];
if (launched === undefined) {
  const store = signInStore(
    {
      platform: process.platform,
      arch: process.arch,
      perl: spawnSync("perl", ["-e", "1"], { stdio: "ignore" }).status === 0,
    },
    process.execPath,
    [...process.execArgv, ...process.argv.slice(1)],
  );
  if (store.kind === "refused")
    refuse(
      `the CLI keeps its sign-ins in the kernel keyring, and every run gives it a session keyring of the run's own so that no login session ending under it can take them away; this machine lacks ${store.missing}.`,
    );
  if (store.kind === "run-keyring") {
    const child = spawnSync(store.command, store.args, {
      stdio: "inherit",
      env: { ...process.env, [runSignInStoreVariable]: store.kind },
    });
    process.exit(child.status ?? 1);
  }
  process.env[runSignInStoreVariable] = store.kind;
}
if (process.env[runSignInStoreVariable] === "run-keyring") {
  const probe = spawnSync(process.execPath, ["--input-type=module", "-e", storeProbe], {
    cwd: root,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: tmpdir() },
  });
  if (probe.status !== 0)
    refuse(
      `the CLI could not save a sign-in in the run's own session keyring, so it would fall back to a file and print a line no recording has: ${probe.stderr.split("\n").find((line) => /Error/u.test(line)) ?? `exit ${probe.status}`}`,
    );
}

const product = resolve(String(values.product));
const evidence = resolve(String(values.evidence));
const head = spawnSync("git", ["-C", product, "rev-parse", "HEAD"], { encoding: "utf8" });
const commit =
  values.commit !== ""
    ? String(values.commit)
    : head.status === 0
      ? head.stdout.trim()
      : refuse(`${product} is not a git checkout; pass --commit <sha> for the build it holds.`);
if (!/^[0-9a-f]{40}$/u.test(String(commit))) refuse(`--commit must be a full commit SHA.`);
const dirty =
  values.dirty === true ||
  (values.commit === "" &&
    spawnSync("git", ["-C", product, "status", "--porcelain", "--untracked-files=no"], {
      encoding: "utf8",
    }).stdout.trim() !== "");
mkdirSync(evidence, { recursive: true });
if (
  spawnSync("git", ["-C", evidence, "rev-parse", "--is-inside-work-tree"], {
    encoding: "utf8",
  }).stdout.trim() === "true"
)
  refuse(`${evidence} is inside a git work tree. Write evidence outside any checkout.`);

const filters = passed.filter((arg) => !arg.startsWith("-"));
const selected = (process.env.JOURNEY_ONLY ?? "").split(",").filter((id) => id !== "");
const { journeys } = await import("../journeys/src/journeys/index.ts");
const chosen = journeys
  .filter(
    (journey) => values.journey === "" || String(values.journey).split(",").includes(journey.id),
  )
  .filter((journey) => selected.length === 0 || selected.includes(journey.id))
  .filter((journey) => {
    const file = join(root, "journeys", "test", `${journey.id.split(".")[0]}.journey.ts`);
    return (
      filters.length === 0 ||
      filters.some((filter) => file === resolve(filter) || file.includes(filter))
    );
  });
const kindOf = (journey: (typeof chosen)[number]): JourneyKind =>
  journey.instance === "self-host" || journey.instance === "cloud" ? journey.instance : "local";
const hosted = [
  ...new Set(
    chosen.flatMap((journey) =>
      journey.instance === "self-host" || journey.instance === "cloud" ? [journey.instance] : [],
    ),
  ),
];
const share = process.env[memoryShareVariable];
const selection = {
  workers: Number(values.workers),
  journeys: chosen.length,
  kinds: [...new Set(chosen.map(kindOf))],
};
if (share !== undefined) {
  if (!/^[1-9]\d*$/u.test(share))
    refuse(`${memoryShareVariable} must be the run's planned share of memory in MB, got ${share}.`);
  const plan = withinShare(measuredNeeds, selection, Number(share));
  if (!plan.fits) refuseForMemory(plan.message);
} else if (process.platform === "linux") {
  const available = /^MemAvailable:\s+(\d+) kB$/mu.exec(readFileSync("/proc/meminfo", "utf8"));
  const plan = memoryPlan(measuredNeeds, {
    ...selection,
    availableMb: available === null ? 0 : Math.floor(Number(available[1]) / 1024),
  });
  if (!plan.fits) refuseForMemory(plan.message);
}

const results = join(evidence, String(values.side), "run");
process.exit(
  await runWithoutNetwork({
    suite: "bun run journeys",
    results,
    containers: hosted.includes("self-host"),
    command: process.execPath,
    args: [
      fileURLToPath(new URL("../node_modules/vitest/vitest.mjs", import.meta.url)),
      "run",
      "--config",
      "vitest.journeys.config.ts",
      ...passed,
      ...(values.update === true ? ["--update"] : []),
    ],
    env: {
      ...process.env,
      ...(values.update === true ? {} : { CI: "true" }),
      JOURNEY_SIDE: String(values.side),
      JOURNEY_PRODUCT: product,
      JOURNEY_COMMIT: String(commit),
      JOURNEY_DIRTY: dirty ? "1" : "0",
      JOURNEY_EVIDENCE_DIR: evidence,
      JOURNEY_WORKERS: String(values.workers),
      JOURNEY_TIME_SCALE: String(values["time-scale"]),
      JOURNEY_HOSTED: hosted.join(","),
      ...(values.journey === "" ? {} : { JOURNEY_ONLY: String(values.journey) }),
      LAB_RESULTS_DIR: results,
    },
    cwd: root,
  }),
);
