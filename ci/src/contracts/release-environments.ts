export const guardedEnvironments = ["signing", "publish"] as const;

export const splitCheckCommand = "release split-check";

export interface WorkflowStep {
  readonly uses: string | undefined;
  readonly run: string | undefined;
}

export interface WorkflowJob {
  readonly needs: ReadonlyArray<string>;
  readonly environment: string | undefined;
  readonly uses: string | undefined;
  readonly with: Readonly<Record<string, string>>;
  readonly runs: ReadonlyArray<string>;
  readonly steps: ReadonlyArray<WorkflowStep>;
  readonly runsOn: string;
}

export interface Workflow {
  readonly file: string;
  readonly callableOnly: boolean;
  readonly jobs: Readonly<Record<string, WorkflowJob>>;
}

const inputReference = /^\$\{\{\s*inputs\.([\w-]+)\s*\}\}$/u;

const resolve = (value: string, inputs: Readonly<Record<string, string>>): string => {
  const reference = inputReference.exec(value.trim());
  return reference === null ? value : (inputs[reference[1] ?? ""] ?? "");
};

const mayName = (environment: string) =>
  guardedEnvironments.filter((name) =>
    environment.includes("${{") ? environment.includes(`'${name}'`) : environment === name,
  );

export const unguardedEnvironmentProblems = (
  workflows: ReadonlyArray<Workflow>,
): ReadonlyArray<string> => {
  const byFile = new Map(workflows.map((workflow) => [workflow.file, workflow]));
  const problems = new Set<string>();
  const visit = (
    workflow: Workflow,
    inputs: Readonly<Record<string, string>>,
    callerGuarded: boolean,
    entry: string,
    depth: number,
  ) => {
    const guarded = (id: string, seen: Set<string> = new Set()): boolean => {
      const job = workflow.jobs[id];
      if (job === undefined || seen.has(id)) return false;
      seen.add(id);
      return job.needs.some(
        (need) =>
          (workflow.jobs[need]?.runs.some((run) => run.includes(splitCheckCommand)) ?? false) ||
          guarded(need, seen),
      );
    };
    for (const [id, job] of Object.entries(workflow.jobs)) {
      const safe = callerGuarded || guarded(id);
      if (job.uses !== undefined) {
        const called = byFile.get(job.uses.replace(/^\.\//u, ""));
        if (called !== undefined && depth < 8)
          visit(
            called,
            Object.fromEntries(
              Object.entries(job.with).map(([name, value]) => [name, resolve(value, inputs)]),
            ),
            safe,
            entry,
            depth + 1,
          );
        continue;
      }
      if (job.environment === undefined || safe) continue;
      for (const name of mayName(resolve(job.environment, inputs)))
        problems.add(
          `${workflow.file} job ${id} can run in the ${name} environment without ${splitCheckCommand} before it in the run (started by ${entry})`,
        );
    }
  };
  for (const workflow of workflows)
    if (!workflow.callableOnly) visit(workflow, {}, false, workflow.file, 0);
  return [...problems].toSorted();
};

export const dockerStoreAction = "./.github/actions/docker-store";

export const dockerIsolatedWorkflows = [
  ".github/workflows/release-pipeline.yml",
  ".github/workflows/release-verify.yml",
  ".github/workflows/release.yml",
  ".github/workflows/release-candidate.yml",
  ".github/workflows/apps-publish.yml",
  ".github/workflows/public-export.yml",
  ".github/workflows/apps-watch.yml",
  ".github/workflows/cloud-deploy.yml",
  ".github/workflows/cloud-bundles.yml",
  ".github/workflows/cloud-versions.yml",
] as const;

const dockerCommand = /(?:^|[\s;&|(])(?:docker|skopeo)\s/u;
const linuxDockerCommand = /cli\.ts (?:products build|release (?:finish|publish))\b/u;

const mayRunOnLinux = (runsOn: string) => runsOn.includes("${{") || runsOn.includes("ubuntu");

export const unisolatedDockerProblems = (
  workflows: ReadonlyArray<Workflow>,
  actions: Readonly<Record<string, ReadonlyArray<WorkflowStep>>>,
): ReadonlyArray<string> => {
  const reaches = (step: WorkflowStep, linux: boolean, depth: number): boolean => {
    if (step.run !== undefined && dockerCommand.test(step.run)) return true;
    if (step.run !== undefined && linux && linuxDockerCommand.test(step.run)) return true;
    if (step.uses === undefined || step.uses === dockerStoreAction) return false;
    if (step.uses.startsWith("docker/")) return true;
    const inner = actions[step.uses.replace(/^\.\//u, "").replace(/\/$/u, "")];
    return (
      inner !== undefined && depth < 8 && inner.some((child) => reaches(child, linux, depth + 1))
    );
  };
  return workflows
    .filter((workflow) => dockerIsolatedWorkflows.some((file) => file === workflow.file))
    .flatMap((workflow) =>
      Object.entries(workflow.jobs).flatMap(([id, job]) => {
        const linux = mayRunOnLinux(job.runsOn);
        const first = job.steps.findIndex((step) => reaches(step, linux, 0));
        if (first === -1) return [];
        const isolated = job.steps.slice(0, first).some((step) => step.uses === dockerStoreAction);
        if (isolated) return [];
        const step = job.steps[first];
        return [
          `${workflow.file} job ${id} reaches Docker at step ${first + 1} (${step?.uses ?? step?.run?.split("\n")[0]?.slice(0, 60) ?? ""}) before ${dockerStoreAction}, so it would run on the organization's shared Docker store`,
        ];
      }),
    )
    .toSorted();
};
