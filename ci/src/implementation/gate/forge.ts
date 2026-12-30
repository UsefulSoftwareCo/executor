import { Effect, Schema } from "effect";
import { CommitSha, type ProofSubject } from "../../contracts/proof-manifest.ts";
import type { GateRun } from "../../contracts/gate.ts";
import { commitOf, git, GitFailed, type ResolvedCommits } from "../proof-git.ts";
import { resolvePlanCommits } from "./plan.ts";

export type BaseRule =
  | { readonly kind: "merge-commit" }
  | { readonly kind: "merge-base"; readonly ref: string }
  | { readonly kind: "previous"; readonly commit: string };

export type ForgeContext = {
  readonly forge: string;
  readonly tested: CommitSha;
  readonly run: GateRun | undefined;
  readonly subject: ProofSubject | undefined;
  readonly base: BaseRule;
};

export const resolveCommits = (root: string, context: Pick<ForgeContext, "tested" | "base">) =>
  Effect.try({
    try: () => {
      const resolved = resolvePlanCommits(root, context.tested, context.base);
      return {
        head: Schema.decodeSync(CommitSha)(resolved.head),
        base: Schema.decodeSync(CommitSha)(resolved.base),
        tested: context.tested,
      } satisfies ResolvedCommits;
    },
    catch: (error) => new GitFailed({ message: String(error) }),
  });

export const localContext = (root: string, baseRef: string) =>
  Effect.gen(function* () {
    const tested = yield* commitOf(root, "HEAD");
    const branch = (yield* git(root, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
    return {
      forge: `local (${branch})`,
      tested,
      run: undefined,
      subject: undefined,
      base: { kind: "merge-base", ref: baseRef },
    } satisfies ForgeContext;
  });

export class ForgeFailed extends Schema.TaggedError<ForgeFailed>()("ForgeFailed", {
  message: Schema.String,
}) {}
