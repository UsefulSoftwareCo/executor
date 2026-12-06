import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Validator } from "@cfworker/json-schema";
import { parse } from "yaml";

const schema = JSON.parse(
  readFileSync(new URL("./workflow-schema/github-workflow.json", import.meta.url), "utf8"),
) as Record<string, unknown>;

const listed = spawnSync(
  "git",
  [
    "ls-files",
    "-z",
    "--",
    ".github/workflows/*.yml",
    ".github/workflows/*.yaml",
    ".github/actions/*/action.yml",
  ],
  { encoding: "utf8" },
);
if (listed.status !== 0) {
  console.error(`git ls-files failed: ${listed.error?.message ?? listed.stderr}`);
  process.exit(2);
}
const files = listed.stdout.split("\0").filter((file) => file !== "");

const problems: Array<string> = [];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const usesOf = (value: unknown): ReadonlyArray<string> => {
  if (Array.isArray(value)) return value.flatMap(usesOf);
  if (!isRecord(value)) return [];
  return Object.entries(value).flatMap(([key, inner]) =>
    key === "uses" && typeof inner === "string" ? [inner] : usesOf(inner),
  );
};

const checkoutPaths = (value: unknown): ReadonlyArray<string> => {
  if (Array.isArray(value)) return value.flatMap(checkoutPaths);
  if (!isRecord(value)) return [];
  const own =
    typeof value.uses === "string" &&
    value.uses.startsWith("actions/checkout@") &&
    isRecord(value.with) &&
    typeof value.with.path === "string"
      ? [value.with.path.replace(/^\.\//u, "").replace(/\/$/u, "")]
      : [];
  return [...own, ...Object.values(value).flatMap(checkoutPaths)];
};

const checkLocalUses = (file: string, document: unknown) => {
  const checkouts = checkoutPaths(document);
  for (const uses of usesOf(document)) {
    if (!uses.startsWith("./")) continue;
    const inCheckout = checkouts.find((path) => uses.startsWith(`./${path}/`));
    const target = inCheckout === undefined ? uses.slice(2) : uses.slice(inCheckout.length + 3);
    const exists =
      target.endsWith(".yml") || target.endsWith(".yaml")
        ? existsSync(target)
        : existsSync(join(target, "action.yml")) || existsSync(join(target, "action.yaml"));
    if (!exists) problems.push(`${file}: uses ${uses}, which is not in the repository`);
  }
};

const artifactSteps = (jobs: Record<string, unknown>, action: string) =>
  Object.entries(jobs).flatMap(([job, body]) =>
    isRecord(body) && Array.isArray(body.steps)
      ? body.steps.flatMap((step: unknown) =>
          isRecord(step) &&
          typeof step.uses === "string" &&
          step.uses.startsWith(`actions/${action}@`) &&
          isRecord(step.with)
            ? [
                {
                  job,
                  spec: String(step.with.name ?? step.with.pattern ?? ""),
                },
              ]
            : [],
        )
      : [],
  );

const expressions = /\$\{\{[^}]*\}\}/gu;

const globPart = (text: string) =>
  text
    .split("*")
    .map((part) => part.replace(/[.+?^$()|[\]\\{}]/gu, "\\$&"))
    .join(".*");

const matchesUpload = (pattern: string, name: string) =>
  new RegExp(`^${pattern.split(expressions).map(globPart).join(".*")}$`, "u").test(
    name.replace(expressions, "x"),
  );

const checkArtifactAttempts = (file: string, jobs: Record<string, unknown>) => {
  const uploads = artifactSteps(jobs, "upload-artifact");
  for (const download of artifactSteps(jobs, "download-artifact")) {
    if (download.spec.includes("github.run_attempt")) continue;
    const upload = uploads.find((candidate) => matchesUpload(download.spec, candidate.spec));
    if (upload !== undefined)
      problems.push(
        `${file}: job ${download.job} downloads ${download.spec}, which job ${upload.job} uploads as ${upload.spec} in every attempt of a run, without naming github.run_attempt; a re-run then reads whichever attempt's copy GitHub numbered highest, so name the artifact -attempt-\${{ github.run_attempt }} in both`,
      );
  }
};

for (const file of files) {
  let document: unknown;
  try {
    document = parse(readFileSync(file, "utf8"));
  } catch (error) {
    problems.push(
      `${file}: is not valid YAML: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`,
    );
    continue;
  }
  checkLocalUses(file, document);
  if (file.startsWith(".github/actions/")) continue;
  const result = new Validator(schema, "7", false).validate(document);
  if (!result.valid) {
    const locations = result.errors.map((error) => error.instanceLocation);
    const deepest = result.errors.filter(
      (error) =>
        !locations.some(
          (other) =>
            other !== error.instanceLocation && other.startsWith(`${error.instanceLocation}/`),
        ),
    );
    const named = [
      ...new Set(deepest.map((error) => error.instanceLocation.replace(/^#/u, "") || "/")),
    ];
    problems.push(
      `${file}: does not match GitHub's workflow syntax at ${named.slice(0, 5).join(", ")}`,
    );
  }
  const jobs = isRecord(document) && isRecord(document.jobs) ? document.jobs : {};
  checkArtifactAttempts(file, jobs);
  for (const [name, job] of Object.entries(jobs)) {
    const needs = isRecord(job) ? job.needs : undefined;
    for (const needed of typeof needs === "string" ? [needs] : Array.isArray(needs) ? needs : [])
      if (typeof needed === "string" && !Object.hasOwn(jobs, needed))
        problems.push(`${file}: job ${name} needs ${needed}, which is not a job of this workflow`);
  }
}

if (problems.length > 0) {
  console.error("GitHub Actions files GitHub would refuse or run wrongly:");
  for (const problem of problems) console.error(`  ${problem}`);
  console.error(
    "The schema is scripts/workflow-schema/github-workflow.json; scripts/workflow-schema/README.md says where it comes from.",
  );
  process.exit(1);
}
console.log(
  `${files.length} workflow and action files match GitHub's syntax and name only jobs and actions that exist.`,
);
