import { Option, Schema } from "effect";

export const forgeRepository = "https://github.com/UsefulSoftwareCo/executor-next";

export const runUrl = (id: string) => `${forgeRepository}/actions/runs/${id}`;

export const commitUrl = (commit: string) => `${forgeRepository}/commit/${commit}`;

export const isDefaultBranch = (ref: string | null) => ref === "refs/heads/main";

export const isPullRequest = (event: string, ref: string | null) =>
  event === "pull_request" || (ref?.startsWith("refs/pull/") ?? false);

const GithubStep = Schema.Struct({
  name: Schema.String,
  started_at: Schema.NullOr(Schema.String),
  completed_at: Schema.NullOr(Schema.String),
});

const GithubJob = Schema.Struct({
  name: Schema.String,
  run_id: Schema.Number,
  created_at: Schema.NullOr(Schema.String),
  started_at: Schema.NullOr(Schema.String),
  completed_at: Schema.NullOr(Schema.String),
  conclusion: Schema.NullOr(Schema.String),
  runner_name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  steps: Schema.Array(GithubStep),
});

export const GithubJobs = Schema.Struct({ jobs: Schema.Array(GithubJob) });

export type ForgeJob = {
  readonly name: string;
  readonly createdAt: string | null;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly skipped: boolean;
  readonly runner: string | null;
  readonly steps: ReadonlyArray<{
    readonly name: string;
    readonly startedAt: string | null;
    readonly completedAt: string | null;
  }>;
};

export const jobsOf = (body: unknown) =>
  Option.getOrUndefined(
    Option.map(Schema.decodeUnknownOption(GithubJobs)(body), (decoded) => ({
      run: String(decoded.jobs[0]?.run_id ?? ""),
      jobs: decoded.jobs.map((job): ForgeJob => ({
        name: job.name,
        createdAt: job.created_at,
        startedAt: job.started_at,
        completedAt: job.completed_at,
        skipped: job.conclusion === "skipped",
        runner: job.runner_name ?? null,
        steps: job.steps.map((step) => ({
          name: step.name,
          startedAt: step.started_at,
          completedAt: step.completed_at,
        })),
      })),
    })),
  );

const stepWords: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(Set up job|Set up runner)$/u, "Start the machine"],
  [/checkout/iu, "Check out the code"],
  [/setup-bun|setup-node|gate-setup|install/iu, "Install tools and dependencies"],
  [/cache\/restore/iu, "Restore saved results"],
  [/cache\/save|upload-artifact|download-artifact/iu, "Save and pass on results"],
  [/^Post |^Complete job$/u, "Clean up the machine"],
];

export const plainStepName = (name: string) =>
  stepWords.find(([pattern]) => pattern.test(name))?.[1] ?? name;
