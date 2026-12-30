import { Effect, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { CommitSha } from "../contracts/proof-manifest.ts";
import { parseContractDiff } from "./contract-diff.ts";

export { parseContractDiff } from "./contract-diff.ts";

export class GitFailed extends Schema.TaggedError<GitFailed>()("GitFailed", {
  message: Schema.String,
}) {}

export const git = (
  cwd: string,
  args: ReadonlyArray<string>,
  env?: { readonly [name: string]: string },
) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const child = yield* spawner.spawn(
      ChildProcess.make("git", [...args], {
        cwd,
        ...(env === undefined ? {} : { env: { ...env }, extendEnv: true }),
      }),
    );
    const [stdout, stderr, code] = yield* Effect.all(
      [
        child.stdout.pipe(Stream.decodeText(), Stream.mkString),
        child.stderr.pipe(Stream.decodeText(), Stream.mkString),
        child.exitCode,
      ],
      { concurrency: "unbounded" },
    );
    if (Number(code) !== 0)
      return yield* new GitFailed({
        message: `git ${args.join(" ")} exited with ${Number(code)}: ${stderr.trim()}`,
      });
    return stdout;
  }).pipe(
    Effect.scoped,
    Effect.catchIf(
      (error) => !Schema.is(GitFailed)(error),
      (error) =>
        Effect.fail(new GitFailed({ message: `git ${args.join(" ")} failed: ${String(error)}` })),
    ),
  );

export const commitOf = (cwd: string, revision: string) =>
  git(cwd, ["rev-parse", "--verify", `${revision}^{commit}`]).pipe(
    Effect.flatMap((out) => Schema.decodeUnknownEffect(CommitSha)(out.trim())),
    Effect.mapError(() => new GitFailed({ message: `${revision} is not a commit in ${cwd}` })),
  );

export const insideWorkTree = (directory: string) =>
  git(directory, ["rev-parse", "--is-inside-work-tree"]).pipe(
    Effect.map((out) => out.trim() === "true"),
    Effect.catch(() => Effect.succeed(false)),
  );

export type ResolvedCommits = {
  readonly head: CommitSha;
  readonly base: CommitSha;
  readonly tested: CommitSha;
};

export const contractDiff = (cwd: string, base: CommitSha, head: CommitSha, root: string) =>
  git(cwd, [
    "-c",
    "core.quotePath=false",
    "diff",
    "--no-ext-diff",
    "--no-color",
    "--no-renames",
    "--text",
    "--unified=0",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    base,
    head,
    "--",
    root,
  ]).pipe(Effect.map((patch) => parseContractDiff(root, base, head, patch)));
