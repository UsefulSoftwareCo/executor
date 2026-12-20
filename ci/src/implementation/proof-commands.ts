import { resolveCommits } from "./gate/forge.ts";
import { Config, Console, Effect, FileSystem, Option, Schema } from "effect";
import { Command, Flag } from "effect/cli";
import { CommitSha, type ProofRun, type ProofSubject } from "../contracts/proof-manifest.ts";
import { buildBundle } from "./proof-build.ts";
import { commitOf, contractDiff } from "./proof-git.ts";
import { PublishFailed, markPending, publishBundle } from "./proof-publish.ts";
import { probeRefusals } from "./proof-refusal-probe.ts";
import { RehearsalScenario, writeRehearsalEvidence } from "./proof-rehearsal.ts";
import { showCommand } from "./proof-show.ts";

const githubRun = Effect.gen(function* () {
  const repository = yield* Config.NonEmptyString("GITHUB_REPOSITORY");
  const server = yield* Config.NonEmptyString("GITHUB_SERVER_URL").pipe(
    Config.withDefault("https://github.com"),
  );
  const id = yield* Config.NonEmptyString("GITHUB_RUN_ID");
  const run: ProofRun = {
    id,
    attempt: yield* Config.Int("GITHUB_RUN_ATTEMPT"),
    event: yield* Config.NonEmptyString("GITHUB_EVENT_NAME"),
    ref: yield* Config.NonEmptyString("GITHUB_REF"),
    workflowRef: yield* Config.NonEmptyString("GITHUB_WORKFLOW_REF"),
    url: `${server}/${repository}/actions/runs/${id}`,
  };
  const tested = yield* Config.NonEmptyString("GITHUB_SHA");
  return { repository, run, tested, branch: yield* Config.NonEmptyString("GITHUB_REF_NAME") };
});

const githubAccess = Effect.gen(function* () {
  return {
    repository: yield* Config.NonEmptyString("GITHUB_REPOSITORY"),
    token: yield* Config.Redacted("GITHUB_TOKEN"),
    apiUrl: yield* Config.NonEmptyString("GITHUB_API_URL").pipe(
      Config.withDefault("https://api.github.com"),
    ),
  };
});

const appendSummary = (text: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Config.String("GITHUB_STEP_SUMMARY").pipe(Config.option);
    if (Option.isSome(path) && path.value !== "")
      yield* fs.writeFileString(path.value, `${text}\n`, { flag: "a" });
  });

const writeOutputs = (outputs: Record<string, string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Config.String("GITHUB_OUTPUT").pipe(Config.option);
    if (Option.isNone(path) || path.value === "") return;
    const lines = Object.entries(outputs).map(([key, value]) => `${key}=${value}`);
    yield* fs.writeFileString(path.value, `${lines.join("\n")}\n`, { flag: "a" });
  });

const subjectFlags = {
  subject: Flag.Literals("subject", ["pull-request", "rehearsal"]),
  pullRequest: Flag.Int("pull-request"),
};

const build = Command.make(
  "build",
  {
    evidence: Flag.Directory("evidence", { mustExist: true }),
    out: Flag.String("out"),
    ...subjectFlags,
    baseRef: Flag.String("base-ref").pipe(Flag.withDefault("origin/main")),
    repositoryDirectory: Flag.Directory("repository", { mustExist: true }).pipe(
      Flag.withDefault("."),
    ),
    surfaceRoot: Flag.String("surface-root").pipe(Flag.withDefault("surface")),
    contractRepository: Flag.Directory("contract-repository", { mustExist: true }).pipe(
      Flag.optional,
    ),
    contractBase: Flag.String("contract-base").pipe(Flag.optional),
    contractHead: Flag.String("contract-head").pipe(Flag.optional),
  },
  (flags) =>
    Effect.gen(function* () {
      const github = yield* githubRun;
      const tested = yield* Schema.decodeUnknownEffect(CommitSha)(github.tested);
      const commits = yield* resolveCommits(flags.repositoryDirectory, {
        tested,
        base:
          flags.subject === "pull-request"
            ? { kind: "merge-commit" }
            : { kind: "merge-base", ref: flags.baseRef },
      });
      const subject: ProofSubject =
        flags.subject === "pull-request"
          ? { _tag: "PullRequest", number: flags.pullRequest }
          : { _tag: "Rehearsal", branch: github.branch, postedOn: flags.pullRequest };
      const contractDirectory = Option.getOrElse(
        flags.contractRepository,
        () => flags.repositoryDirectory,
      );
      const manifest = yield* buildBundle({
        evidenceDirectory: flags.evidence,
        outputDirectory: flags.out,
        repositoryDirectory: flags.repositoryDirectory,
        repository: github.repository,
        subject,
        commits,
        run: github.run,
        contract: {
          directory: contractDirectory,
          root: flags.surfaceRoot,
          base: Option.isSome(flags.contractBase)
            ? yield* commitOf(contractDirectory, flags.contractBase.value)
            : commits.base,
          head: Option.isSome(flags.contractHead)
            ? yield* commitOf(contractDirectory, flags.contractHead.value)
            : commits.head,
        },
      });
      yield* Console.log(
        JSON.stringify({
          verdict: manifest.verdict,
          counts: manifest.counts,
          commits: manifest.commits,
        }),
      );
    }),
).pipe(
  Command.withDescription("Assemble a proof bundle from a directory of evidence and results."),
);

const publish = Command.make(
  "publish",
  {
    bundle: Flag.Directory("bundle", { mustExist: true }),
    report: Flag.String("report").pipe(Flag.optional),
  },
  (flags) =>
    Effect.gen(function* () {
      const oidcRequest = {
        url: yield* Config.NonEmptyString("ACTIONS_ID_TOKEN_REQUEST_URL"),
        token: yield* Config.Redacted("ACTIONS_ID_TOKEN_REQUEST_TOKEN"),
      };
      const result = yield* publishBundle({
        directory: flags.bundle,
        oidcRequest,
        access: yield* githubAccess,
      });
      const text = JSON.stringify(result, null, 2);
      yield* Console.log(text);
      if (Option.isSome(flags.report)) {
        const fs = yield* FileSystem.FileSystem;
        yield* fs.writeFileString(flags.report.value, text);
      }
      yield* writeOutputs({
        viewer: result.viewer,
        comment: result.comment,
        verdict: result.verdict,
      });
      yield* appendSummary(
        [
          `### Proof ${result.verdict}`,
          "",
          `- Viewer: ${result.viewer}`,
          `- Comment: ${result.comment} (${result.edited ? "edited in place" : "created"})`,
          `- Bundle: ${result.bundleFiles} files, ${result.bundleBytes} bytes`,
          `- Links live after ${result.millisecondsToLinksLive} ms, comment updated after ${result.millisecondsToCommentUpdated} ms`,
          `- GitHub API calls: ${result.githubCalls}; proof store requests: ${result.uploadRequests}`,
        ].join("\n"),
      );
    }),
).pipe(
  Command.withDescription(
    "Upload a built bundle to the proof store and summarise it on the pull request.",
  ),
);

const pending = Command.make("pending", { ...subjectFlags, head: Flag.String("head") }, (flags) =>
  Effect.gen(function* () {
    const github = yield* githubRun;
    const head = yield* Schema.decodeUnknownEffect(CommitSha)(flags.head);
    const result = yield* markPending({
      subject:
        flags.subject === "pull-request"
          ? { _tag: "PullRequest", number: flags.pullRequest }
          : { _tag: "Rehearsal", branch: github.branch, postedOn: flags.pullRequest },
      head,
      runUrl: github.run.url,
      access: yield* githubAccess,
    });
    yield* Console.log(JSON.stringify(result));
  }),
).pipe(Command.withDescription("Mark the proof comment as pending for a new head commit."));

const diff = Command.make(
  "contract-diff",
  {
    base: Flag.String("base"),
    head: Flag.String("head").pipe(Flag.withDefault("HEAD")),
    repositoryDirectory: Flag.Directory("repository", { mustExist: true }).pipe(
      Flag.withDefault("."),
    ),
    surfaceRoot: Flag.String("surface-root").pipe(Flag.withDefault("surface")),
  },
  (flags) =>
    Effect.gen(function* () {
      const base = yield* commitOf(flags.repositoryDirectory, flags.base);
      const head = yield* commitOf(flags.repositoryDirectory, flags.head);
      const result = yield* contractDiff(flags.repositoryDirectory, base, head, flags.surfaceRoot);
      yield* Console.log(JSON.stringify(result, null, 2));
    }),
).pipe(Command.withDescription("Print the contract diff between two commits."));

const rehearse = Command.make(
  "rehearsal-evidence",
  {
    scenario: Flag.Literals("scenario", RehearsalScenario.literals),
    out: Flag.String("out"),
  },
  (flags) =>
    Effect.gen(function* () {
      const result = yield* writeRehearsalEvidence(flags.scenario, flags.out);
      yield* Console.log(JSON.stringify(result));
      yield* writeOutputs({
        evidence: result.evidence,
        surface_repository: result.surfaceRepository,
        surface_base: result.surfaceBase,
        surface_head: result.surfaceHead,
      });
    }),
).pipe(
  Command.withDescription(
    "Write synthetic fixture evidence for a rehearsal of the proof pipeline.",
  ),
);

const refusals = Command.make(
  "refusal-probe",
  { bundle: Flag.Directory("bundle", { mustExist: true }), sealed: Flag.String("sealed-token") },
  (flags) =>
    Effect.gen(function* () {
      const result = yield* probeRefusals({
        directory: flags.bundle,
        sealedToken: flags.sealed,
        oidcRequest: {
          url: yield* Config.NonEmptyString("ACTIONS_ID_TOKEN_REQUEST_URL"),
          token: yield* Config.Redacted("ACTIONS_ID_TOKEN_REQUEST_TOKEN"),
        },
      });
      yield* Console.log(JSON.stringify(result, null, 2));
      yield* appendSummary(
        [
          "### Proof store refusals",
          "",
          "| Attempt | Expected | Got |",
          "|---|---|---|",
          ...result.probes.map(
            (probe) => `| ${probe.name} | ${probe.expected} | ${probe.status} |`,
          ),
        ].join("\n"),
      );
      if (result.unexpected > 0)
        return yield* new PublishFailed({
          message: `${result.unexpected} probes got an unexpected answer`,
        });
    }),
).pipe(Command.withDescription("Show that the proof store refuses uploads it must refuse."));

export const proofCommand = Command.make("proof").pipe(
  Command.withDescription("Build, publish and summarise pull request proof."),
  Command.withSubcommands([build, publish, pending, diff, rehearse, refusals, showCommand]),
);
