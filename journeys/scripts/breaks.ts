import { spawnSync, type SpawnSyncOptions } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { JourneyResult } from "@executor-js/lab";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { offlineInstall } from "@executor-js/lab/patched-copy";
import { Effect, Schema } from "effect";
import { journeys } from "../src/journeys/index.ts";
import { allowedFailures, Break, breakFiles, patchedPaths } from "../src/implementation/breaks.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { scratch: { type: "string" } },
});
const ownScratch = join(
  tmpdir(),
  "executor-journey-breaks",
  createHash("sha256").update(root).digest("hex").slice(0, 12),
);
const scratch = resolve(values.scratch ?? ownScratch);
const checkout = join(scratch, "checkout");

const fail = (message: string): never => {
  process.stderr.write(`journeys:breaks: ${message}\n`);
  process.exit(2);
};
const say = (message: string) => process.stdout.write(`journeys:breaks: ${message}\n`);
const run = (command: string, args: ReadonlyArray<string>, options: SpawnSyncOptions = {}) => {
  const result = spawnSync(command, args, { encoding: "utf8", maxBuffer: 2 ** 30, ...options });
  if (result.status !== 0)
    fail(
      `${command} ${args.join(" ")} exited ${result.status}:\n${String(result.stderr).slice(-2000)}`,
    );
  return String(result.stdout ?? "");
};

const selected =
  positionals.length === 0
    ? journeys
    : positionals.map(
        (id) => journeys.find((journey) => journey.id === id) ?? fail(`no journey ${id}`),
      );

const head = run("git", ["-C", root, "rev-parse", "HEAD"]).trim();
const working = run("git", ["-C", root, "diff", "HEAD", "--binary", "--", "apps", "packages"]);
const source = `${head}\n${working}`;
const marker = join(scratch, "source.txt");
const build = (targets: ReadonlySet<string>) => {
  for (const target of ["apps:build", "telemetry:build", "web:build", "desktop:build"])
    if (targets.has(target)) {
      say(`building ${target}`);
      run("nice", ["-n", "10", "bun", "run", target], {
        cwd: checkout,
        stdio: ["ignore", "ignore", "pipe"],
      });
    }
};
const everything = new Set(["apps:build", "telemetry:build", "web:build", "desktop:build"]);

if (!existsSync(marker) || readFileSync(marker, "utf8") !== source) {
  say(
    `preparing a scratch copy of ${head.slice(0, 12)} with this checkout's product changes in ${checkout}`,
  );
  rmSync(scratch, { recursive: true, force: true });
  mkdirSync(checkout, { recursive: true });
  const archive = spawnSync("git", ["-C", root, "archive", "--format=tar", head], {
    maxBuffer: 2 ** 31,
  });
  if (archive.status !== 0) fail("git archive failed");
  if (spawnSync("tar", ["-x", "-C", checkout], { input: archive.stdout }).status !== 0)
    fail("tar could not unpack the copy");
  if (working !== "") run("git", ["apply", "--binary", "-"], { cwd: checkout, input: working });
  const installed = await Effect.runPromise(
    offlineInstall({ root, directory: checkout }).pipe(
      Effect.match({ onSuccess: () => undefined, onFailure: (error) => error.message }),
      Effect.provide(NodeServices.layer),
    ),
  );
  if (installed !== undefined) fail(installed);
  build(everything);
  writeFileSync(marker, source);
}

const touched = (patch: string) => {
  const files = patchedPaths(patch);
  const targets = new Set<string>();
  for (const file of files) {
    if (file.startsWith("packages/apps/")) targets.add("apps:build");
    if (file.startsWith("packages/telemetry/")) targets.add("telemetry:build");
    if (file.startsWith("apps/local/desktop/") || file.startsWith("apps/local/server/"))
      targets.add("desktop:build");
    if (
      file.startsWith("apps/local/web/") ||
      (file.startsWith("packages/") && !file.startsWith("packages/apps/"))
    )
      targets.add("web:build");
  }
  return targets;
};

const evidenceRoot = join(scratch, "evidence");
const outcomes: Array<{ journey: string; verdict: "proved" | "not proved"; detail: string }> = [];
for (const journey of selected) {
  const files = breakFiles(journey.id);
  const patchFile = join(root, files.patch);
  const descriptionFile = join(root, files.description);
  if (!existsSync(patchFile) || !existsSync(descriptionFile)) {
    outcomes.push({
      journey: journey.id,
      verdict: "not proved",
      detail: `no ${files.patch} or ${files.description}`,
    });
    continue;
  }
  const patch = readFileSync(patchFile, "utf8");
  const expected = Schema.decodeUnknownSync(Schema.fromJsonString(Break))(
    readFileSync(descriptionFile, "utf8"),
  );
  const testFile = join(root, "journeys", "test", `${journey.id.split(".")[0]}.journey.ts`);
  if (!existsSync(testFile)) fail(`${journey.id} has no ${testFile}`);
  const targets = touched(patch);
  run("git", ["apply", "-"], { cwd: checkout, input: patch });
  let detail = "";
  try {
    build(targets);
    const evidence = join(evidenceRoot, journey.id);
    rmSync(evidence, { recursive: true, force: true });
    say(`running ${journey.id} with its break applied`);
    spawnSync(
      "nice",
      [
        "-n",
        "10",
        process.execPath,
        join(root, "scripts", "journeys.ts"),
        testFile,
        "--journey",
        journey.id,
        "--product",
        checkout,
        "--commit",
        head,
        "--evidence",
        evidence,
        "--workers",
        "1",
      ],
      {
        cwd: root,
        stdio: ["ignore", "ignore", "ignore"],
        env: {
          ...process.env,
          DO_NOT_TRACK: "1",
          EXECUTOR_DISABLE_ANALYTICS: "1",
          JOURNEY_CLOUD_TEMPLATE: join(scratch, "cloud-template"),
        },
      },
    );
    const resultFile = join(evidence, "after", journey.id, "result.json");
    if (!existsSync(resultFile)) detail = "the journey did not run (no result.json)";
    else {
      const result = Schema.decodeUnknownSync(Schema.fromJsonString(JourneyResult))(
        readFileSync(resultFile, "utf8"),
      );
      const allowed = allowedFailures(journey);
      if (result.status === "passed")
        detail = "the journey passed with its break applied: it does not test what it claims";
      else if (result.failure === undefined)
        detail = "the journey failed but recorded no failure position";
      else if (result.failure.at !== expected.fails || !allowed.kinds.includes(result.failure.kind))
        detail = `failed at ${result.failure.at} by ${result.failure.kind}, not at ${expected.fails} by an assertion:\n${(result.detail ?? "").split("\n").slice(0, 8).join("\n")}`;
      else
        outcomes.push({
          journey: journey.id,
          verdict: "proved",
          detail: `failed at ${result.failure.at} by ${result.failure.kind}`,
        });
    }
  } finally {
    run("git", ["apply", "-R", "-"], { cwd: checkout, input: patch });
    build(targets);
  }
  if (detail !== "") outcomes.push({ journey: journey.id, verdict: "not proved", detail });
}

for (const outcome of outcomes)
  process.stdout.write(
    `${outcome.verdict === "proved" ? "✓" : "×"} ${outcome.journey}: ${outcome.detail}\n`,
  );
const missed = outcomes.filter((outcome) => outcome.verdict !== "proved");
say(
  `${outcomes.length - missed.length} of ${outcomes.length} breaks proved. Evidence in ${evidenceRoot}.`,
);
process.exit(missed.length === 0 ? 0 : 1);
