import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import {
  unguardedEnvironmentProblems,
  unisolatedDockerProblems,
  type Workflow,
  type WorkflowJob,
  type WorkflowStep,
} from "../src/contracts/release-environments.ts";

const directory = ".github/workflows";

const strings = (value: unknown): ReadonlyArray<string> =>
  typeof value === "string" ? [value] : Array.isArray(value) ? value.map(String) : [];

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const stepsOf = (value: unknown): ReadonlyArray<WorkflowStep> =>
  (Array.isArray(value) ? value : []).map((raw) => {
    const step = record(raw);
    return {
      uses: typeof step.uses === "string" ? step.uses : undefined,
      run: typeof step.run === "string" ? step.run : undefined,
    };
  });

const actionsDirectory = ".github/actions";
const actions: Record<string, ReadonlyArray<WorkflowStep>> = Object.fromEntries(
  (existsSync(actionsDirectory) ? readdirSync(actionsDirectory) : []).flatMap((name) => {
    const file = join(actionsDirectory, name, "action.yml");
    return existsSync(file)
      ? [
          [
            `${actionsDirectory}/${name}`,
            stepsOf(record(record(parse(readFileSync(file, "utf8"))).runs).steps),
          ],
        ]
      : [];
  }),
);

const workflows: ReadonlyArray<Workflow> = readdirSync(directory)
  .filter((name) => /\.ya?ml$/u.test(name))
  .toSorted()
  .map((name) => {
    const file = join(directory, name);
    const document = record(parse(readFileSync(file, "utf8")));
    const triggers = document.on ?? document.true;
    const events =
      typeof triggers === "string"
        ? [triggers]
        : Array.isArray(triggers)
          ? triggers.map(String)
          : Object.keys(record(triggers));
    const jobs: Record<string, WorkflowJob> = {};
    for (const [id, raw] of Object.entries(record(document.jobs))) {
      const job = record(raw);
      const environment = job.environment;
      jobs[id] = {
        needs: strings(job.needs),
        environment:
          typeof environment === "string"
            ? environment
            : typeof record(environment).name === "string"
              ? String(record(environment).name)
              : undefined,
        uses: typeof job.uses === "string" ? job.uses : undefined,
        with: Object.fromEntries(
          Object.entries(record(job.with)).map(([key, value]) => [key, String(value)]),
        ),
        runs: (Array.isArray(job.steps) ? job.steps : []).flatMap((step) =>
          typeof record(step).run === "string" ? [String(record(step).run)] : [],
        ),
        steps: stepsOf(job.steps),
        runsOn:
          typeof job["runs-on"] === "string"
            ? job["runs-on"]
            : JSON.stringify(job["runs-on"] ?? ""),
      };
    }
    return {
      file,
      callableOnly: events.length > 0 && events.every((event) => event === "workflow_call"),
      jobs,
    };
  });

const unguarded = unguardedEnvironmentProblems(workflows);
const unisolated = unisolatedDockerProblems(workflows, actions);
if (unguarded.length > 0)
  console.error(
    `A job can use the signing or publish secrets without the split check passing first in its run:\n  ${unguarded.join("\n  ")}`,
  );
if (unisolated.length > 0)
  console.error(
    `A release job reaches Docker on the organization's shared store; run ./.github/actions/docker-store first:\n  ${unisolated.join("\n  ")}`,
  );
if (unguarded.length + unisolated.length > 0) process.exit(1);
console.log(
  `${workflows.length} workflows: every job that can name signing or publish runs after the split check, and every release job that reaches Docker runs on a store of its own`,
);
