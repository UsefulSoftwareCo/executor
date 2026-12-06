import { pushedAtOf } from "./forge-github-env.ts";
import { attemptClock } from "./attempt-clock.ts";
import { Config, DateTime, Effect, FileSystem, Option, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { CommitSha, type ProofSubject } from "../../contracts/proof-manifest.ts";
import type { GateRun, Timeline } from "../../contracts/gate.ts";
import { readGithubEnvironment } from "./forge-github-env.ts";
import { ForgeFailed, type ForgeContext } from "./forge.ts";

export const isGithubActions = Config.String("GITHUB_ACTIONS").pipe(
  Config.option,
  Effect.map((value) => Option.getOrElse(value, () => "") === "true"),
);

export const githubContext = Effect.gen(function* () {
  const environment = yield* Effect.try(() => readGithubEnvironment());
  const run: GateRun = {
    forge: environment.server.replace(/^https?:\/\//u, ""),
    id: environment.runId,
    attempt: environment.attempt,
    url: `${environment.server}/${environment.repository}/actions/runs/${environment.runId}`,
    event: environment.event,
    ref: environment.ref,
  };
  const subject: ProofSubject | undefined =
    environment.pullRequest !== undefined
      ? { _tag: "PullRequest", number: environment.pullRequest }
      : environment.kind === "mainline" && environment.event === "push"
        ? { _tag: "Mainline", branch: environment.branch }
        : undefined;
  const tested = yield* Schema.decodeUnknownEffect(CommitSha)(environment.tested);
  return {
    forge: run.forge,
    tested,
    run,
    subject,
    base: environment.base,
  } satisfies ForgeContext;
}).pipe(
  Effect.mapError(
    (error) => new ForgeFailed({ message: `Could not read the GitHub run: ${String(error)}` }),
  ),
);

const appendTo = (variable: string, text: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const file = yield* Config.String(variable).pipe(Config.option);
    if (Option.isSome(file) && file.value !== "")
      yield* fs.writeFileString(file.value, text, { flag: "a" });
  });

export const githubSummary = (markdown: string) => appendTo("GITHUB_STEP_SUMMARY", `${markdown}\n`);

export const githubOutputs = (outputs: { readonly [name: string]: string }) =>
  appendTo(
    "GITHUB_OUTPUT",
    Object.entries(outputs)
      .map(([name, value]) => `${name}=${value}\n`)
      .join(""),
  );

const escapeData = (text: string) =>
  text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
const escapeProperty = (text: string) =>
  escapeData(text).replaceAll(":", "%3A").replaceAll(",", "%2C");

export const githubAnnotation = (title: string, message: string) =>
  `::error title=${escapeProperty(title)}::${escapeData(message)}`;

export const githubGroup = (title: string, body: string) =>
  `::group::${title}\n${body}\n::endgroup::`;

const RunJson = Schema.Struct({
  created_at: Schema.String,
  head_commit: Schema.NullOr(Schema.Struct({ timestamp: Schema.String })),
});
const JobsJson = Schema.Struct({
  total_count: Schema.Number,
  jobs: Schema.Array(
    Schema.Struct({
      id: Schema.Number,
      name: Schema.String,
      runner_name: Schema.NullOr(Schema.String),
      created_at: Schema.NullOr(Schema.String),
      started_at: Schema.NullOr(Schema.String),
      completed_at: Schema.NullOr(Schema.String),
      conclusion: Schema.NullOr(Schema.String),
      steps: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            name: Schema.String,
            started_at: Schema.NullOr(Schema.String),
            completed_at: Schema.NullOr(Schema.String),
            conclusion: Schema.NullOr(Schema.String),
          }),
        ),
      ),
    }),
  ),
});

export const githubTimeline = Effect.gen(function* () {
  const client = yield* HttpClient.HttpClient;
  const token = yield* Config.Redacted("GITHUB_TOKEN");
  const api = yield* Config.NonEmptyString("GITHUB_API_URL");
  const repository = yield* Config.NonEmptyString("GITHUB_REPOSITORY");
  const id = yield* Config.NonEmptyString("GITHUB_RUN_ID");
  const attempt = yield* Config.NonEmptyString("GITHUB_RUN_ATTEMPT");
  const get = <S extends Schema.Top>(schema: S, url: string) =>
    client
      .execute(
        HttpClientRequest.get(url).pipe(
          HttpClientRequest.bearerToken(Redacted.value(token)),
          HttpClientRequest.setHeaders({
            accept: "application/vnd.github+json",
            "user-agent": "executor-gate",
          }),
        ),
      )
      .pipe(
        Effect.flatMap((response) => response.json),
        Effect.flatMap(Schema.decodeUnknownEffect(schema)),
      );
  const base = `${api}/repos/${repository}/actions/runs/${id}`;
  const pushedAt = pushedAtOf();
  const clock = yield* Effect.tryPromise(() => attemptClock());
  const jobsPage = (page: number) =>
    get(JobsJson, `${base}/attempts/${attempt}/jobs?per_page=100&page=${page}`);
  const [run, first] = yield* Effect.all([get(RunJson, base), jobsPage(1)], { concurrency: 2 });
  const rest = yield* Effect.forEach(
    Array.from({ length: Math.ceil(first.total_count / 100) - 1 }, (_, index) => index + 2),
    jobsPage,
    { concurrency: 2 },
  );
  const jobs = { jobs: [first, ...rest].flatMap((page) => page.jobs) };
  return {
    runCreatedAt: run.created_at,
    headCommitAt: run.head_commit?.timestamp ?? null,
    ...(pushedAt === undefined ? {} : { pushedAt }),
    ...(clock === undefined ? {} : { clock }),
    readAt: DateTime.formatIso(yield* DateTime.now),
    jobs: jobs.jobs.map((job) => ({
      id: job.id,
      name: job.name,
      runner: job.runner_name,
      createdAt: job.created_at,
      startedAt: job.started_at,
      completedAt: job.completed_at,
      conclusion: job.conclusion,
      steps: (job.steps ?? []).map((step) => ({
        name: step.name,
        startedAt: step.started_at,
        completedAt: step.completed_at,
        conclusion: step.conclusion,
      })),
    })),
  } satisfies Timeline;
}).pipe(
  Effect.mapError(
    (error) => new ForgeFailed({ message: `Could not read the run's timeline: ${String(error)}` }),
  ),
);

const AnnotationsJson = Schema.Array(
  Schema.Struct({
    annotation_level: Schema.String,
    title: Schema.NullOr(Schema.String),
    message: Schema.String,
  }),
);

export const jobErrorOf = (job: number) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const token = yield* Config.Redacted("GITHUB_TOKEN");
    const api = yield* Config.NonEmptyString("GITHUB_API_URL");
    const repository = yield* Config.NonEmptyString("GITHUB_REPOSITORY");
    const response = yield* client.execute(
      HttpClientRequest.get(`${api}/repos/${repository}/check-runs/${job}/annotations`).pipe(
        HttpClientRequest.bearerToken(Redacted.value(token)),
        HttpClientRequest.setHeaders({
          accept: "application/vnd.github+json",
          "user-agent": "executor-gate",
        }),
      ),
    );
    const annotations = yield* Schema.decodeUnknownEffect(AnnotationsJson)(yield* response.json);
    return annotations.find(
      (annotation) =>
        annotation.annotation_level === "failure" &&
        !annotation.message.startsWith("Process completed with exit code"),
    )?.message;
  });
