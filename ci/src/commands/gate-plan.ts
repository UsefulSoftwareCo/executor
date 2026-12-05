import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  appendGithubSummary,
  isGithubActionsEnvironment,
  readGithubEnvironment,
  writeGithubOutputs,
} from "../implementation/gate/forge-github-env.ts";
import { attemptClock, clockWords } from "../implementation/gate/attempt-clock.ts";
import {
  admissionBudgetOf,
  admissionSampleOf,
  admissionSampleVariable,
  admissionMatrixOf,
  gitText,
  makePlan,
  readFinishedUnits,
  resolvePlanCommits,
} from "../implementation/gate/plan.ts";
import { renderPlan } from "../implementation/gate/plan-render.ts";
import {
  admissionBudgetVariable,
  reearnBudgetVariable,
  reearnUnitsDefault,
} from "../contracts/gate-paths.ts";

const { values } = parseArgs({
  options: {
    help: { type: "boolean", short: "h" },
    known: { type: "string" },
    out: { type: "string", default: ".gate/plan.json" },
    "base-ref": { type: "string", default: "origin/main" },
    head: { type: "string", default: "HEAD" },
  },
});

if (values.help) {
  process.stdout.write(
    [
      "bun run ci gate-plan [--known DIR] [--out FILE] [--base-ref REF] [--head REF]",
      "",
      "Plan what the gate runs for the commits between the base and the head: which checks, test files,",
      "journeys and admission units the change reaches. Loads with no installed package, so it runs before",
      "bun install. Writes the plan as JSON to --out (default .gate/plan.json) and prints it.",
      "",
      "  --known DIR      results of earlier runs, whose finished units are not planned again",
      "  --base-ref REF   the branch the change merges into (default origin/main)",
      "  --head REF       the commit to plan (default HEAD)",
      "",
    ].join("\n"),
  );
  process.exit(0);
}

const root = resolve(".");
const github = isGithubActionsEnvironment();
const environment = github ? readGithubEnvironment() : undefined;
const tested = environment?.tested ?? gitText(root, ["rev-parse", values.head]).trim();
const commits = resolvePlanCommits(
  root,
  tested,
  environment?.base ?? { kind: "merge-base", ref: values["base-ref"] },
);
const clock = await attemptClock();
if (clock !== undefined)
  process.stdout.write(`gate-plan: this attempt's clock starts at ${clockWords(clock)}\n`);
const plan = makePlan({
  root,
  commits,
  ...(clock === undefined ? {} : { plannedAtMs: Date.now() - Date.parse(clock.startedAt) }),
  kind: environment?.kind ?? "local",
  known: values.known === undefined ? undefined : resolve(values.known),
  finished: readFinishedUnits(
    values.known === undefined ? undefined : resolve(values.known),
    commits.tested,
  ),
  platform: { os: process.platform, arch: process.arch, node: process.versions.node },
  budget:
    environment?.kind === "scheduled"
      ? admissionBudgetOf(
          process.env[reearnBudgetVariable],
          reearnBudgetVariable,
          reearnUnitsDefault,
        )
      : {
          ...admissionBudgetOf(process.env[admissionBudgetVariable]),
          ...(admissionSampleOf(process.env[admissionSampleVariable]) ? { sample: true } : {}),
        },
});

const out = resolve(values.out);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify(plan, null, 2)}\n`);
const text = renderPlan(plan);
process.stdout.write(`${text}\n`);

const shards = plan.journeys.shards.map((shard) => ({
  index: shard.index,
  pool: shard.pool ?? "local",
}));
writeGithubOutputs({
  "journey-shards": JSON.stringify(shards),
  "journey-sides": JSON.stringify(plan.journeys.sides),
  "has-journeys": shards.length > 0 ? "true" : "false",
  "has-hosted": plan.hosted.planned ? "true" : "false",
  "admission-now": admissionMatrixOf(plan.admissionUnits.now),
  "has-admission-now": plan.admissionUnits.now.length > 0 ? "true" : "false",
  "admission-later": admissionMatrixOf(plan.admissionUnits.later),
  "has-admission-later": plan.admissionUnits.later.length > 0 ? "true" : "false",
  clock: clock === undefined ? "" : JSON.stringify(clock),
});
if (github) appendGithubSummary(`### Plan\n\n\`\`\`\n${text}\n\`\`\``);
