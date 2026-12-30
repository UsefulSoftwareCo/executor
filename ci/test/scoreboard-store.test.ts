import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { proofUploadPolicy, type GithubOidcClaims } from "../src/contracts/proof-store.ts";
import {
  ownerAccessProblems,
  scoreboardWritePolicy,
  sourceWriteProblems,
} from "../src/contracts/scoreboard-store.ts";
import declarations from "./scoreboard-store.verifies.ts";

const kinds = [
  "gate-report",
  "deploy-record",
  "forge-jobs",
  "release-record",
  "flake-event",
  "gate-research-log",
] as const;
const workflows = [
  "proof.yml",
  "cloud-deploy.yml",
  "scoreboard.yml",
  "release-pipeline.yml",
  "other.yml",
] as const;
const refs = [
  "refs/heads/main",
  "refs/pull/7/merge",
  "refs/heads/ci-revamp-deploy2",
  "refs/heads/ci-revamp-scoreboard2",
  "refs/heads/feature",
] as const;
const runUrl = (run: string, attempt: string) =>
  `https://github.com/${proofUploadPolicy.repository}/actions/runs/${run}/attempts/${attempt}`;

const bodyOf = (kind: (typeof kinds)[number], run: string, attempt: string): unknown => {
  switch (kind) {
    case "gate-report":
      return { run: { id: run, attempt: Number(attempt) } };
    case "deploy-record":
      return { runUrl: `https://github.com/${proofUploadPolicy.repository}/actions/runs/${run}` };
    case "forge-jobs":
      return { jobs: [{ run_id: Number(run), run_attempt: Number(attempt) }] };
    case "release-record":
      return { run: runUrl(run, attempt) };
    case "flake-event":
      return { observed: { runUrl: runUrl(run, attempt) } };
    case "gate-research-log":
      return { run };
  }
};

tests(declarations, {
  "accepts-only-a-runs-own-record": property(
    {
      kind: Schema.Literals(kinds),
      workflow: Schema.Literals(workflows),
      ref: Schema.Literals(refs),
      pullRequestEvent: Schema.Boolean,
      selfHosted: Schema.Boolean,
      otherRepository: Schema.Boolean,
      describesOtherRun: Schema.Boolean,
      describesOtherAttempt: Schema.Boolean,
      namedForOtherRun: Schema.Boolean,
      saysOtherRef: Schema.Boolean,
      imported: Schema.Boolean,
    },
    (input) =>
      Effect.sync(() => {
        const run = "4242";
        const attempt = "2";
        const claims: GithubOidcClaims = {
          repository: input.otherRepository ? "someone/else" : proofUploadPolicy.repository,
          repository_id: proofUploadPolicy.repositoryId,
          repository_owner_id: proofUploadPolicy.repositoryOwnerId,
          ref: input.ref,
          sha: "a".repeat(40),
          run_id: run,
          run_attempt: attempt,
          event_name: input.pullRequestEvent ? "pull_request" : "push",
          job_workflow_ref: `${proofUploadPolicy.workflowPrefix}${input.workflow}@${input.ref}`,
          workflow_ref: `${proofUploadPolicy.workflowPrefix}${input.workflow}@${input.ref}`,
          runner_environment: input.selfHosted ? "self-hosted" : "github-hosted",
        };
        const problems = sourceWriteProblems(claims, {
          schema: "executor-scoreboard-source/v1",
          kind: input.kind,
          id: `run-${input.namedForOtherRun ? "999" : run}-${attempt}-${input.kind}`,
          origin: { file: "record.json", imported: input.imported ? "from-report-table" : "no" },
          ref: input.saysOtherRef ? "refs/heads/elsewhere" : input.ref,
          addedAt: "2026-11-26T00:00:00.000Z",
          body: bodyOf(
            input.kind,
            input.describesOtherRun ? "999" : run,
            input.describesOtherAttempt ? "1" : attempt,
          ),
        });
        const rule = scoreboardWritePolicy.sources[input.kind];
        const branch = input.ref.startsWith("refs/heads/")
          ? input.ref.slice("refs/heads/".length)
          : undefined;
        const refAllowed =
          rule !== undefined &&
          (input.ref.startsWith("refs/pull/")
            ? rule.pullRequests && input.pullRequestEvent
            : branch !== undefined && rule.branches.includes(branch));
        const attemptChecked = input.kind !== "deploy-record";
        const accepted =
          rule !== undefined &&
          !input.otherRepository &&
          refAllowed &&
          rule.workflows.includes(input.workflow) &&
          !input.describesOtherRun &&
          !(attemptChecked && input.describesOtherAttempt) &&
          !input.namedForOtherRun &&
          !input.saysOtherRef &&
          !input.imported;
        expect(problems.length === 0).toBe(accepted);
      }),
    { runs: 300 },
  ),
  "files-a-gate-report-wherever-proof-is-stored": property(
    {
      branch: Schema.Literals([
        ...proofUploadPolicy.mainlineBranches,
        "gate-rehearsal",
        "feature",
        "release",
      ]),
    },
    ({ branch }) =>
      Effect.sync(() => {
        const ref = `refs/heads/${branch}`;
        const workflow = `${proofUploadPolicy.workflowPrefix}proof.yml@${ref}`;
        const claims: GithubOidcClaims = {
          repository: proofUploadPolicy.repository,
          repository_id: proofUploadPolicy.repositoryId,
          repository_owner_id: proofUploadPolicy.repositoryOwnerId,
          ref,
          sha: "b".repeat(40),
          run_id: "77",
          run_attempt: "1",
          event_name: "push",
          job_workflow_ref: workflow,
          workflow_ref: workflow,
          runner_environment: "github-hosted",
        };
        const problems = sourceWriteProblems(claims, {
          schema: "executor-scoreboard-source/v1",
          kind: "gate-report",
          id: "run-77-1-gate-report",
          origin: { file: "gate-report.json", imported: "no" },
          ref,
          addedAt: "2026-11-26T00:00:00.000Z",
          body: { run: { id: "77", attempt: 1 } },
        });
        const storesProof = proofUploadPolicy.mainlineBranches.some((stored) => stored === branch);
        expect(problems).toEqual(
          storesProof ? [] : [`a run on ${ref} may not file a gate-report record`],
        );
      }),
  ),
  "page-only-for-the-owner": property(
    {
      email: Schema.Literals(["owner", "owner-shouting", "someone-else"]),
      audience: Schema.Literals(["this-app", "another-app", "both"]),
      issuer: Schema.Literals(["account", "elsewhere"]),
      configured: Schema.Boolean,
    },
    (input) =>
      Effect.sync(() => {
        const app = "app-audience";
        const owner = "owner@example.test";
        const teamDomain = "https://example-team.cloudflareaccess.com";
        const problems = ownerAccessProblems(
          {
            email:
              input.email === "owner"
                ? owner
                : input.email === "owner-shouting"
                  ? owner.toUpperCase()
                  : "someone@example.com",
            aud:
              input.audience === "this-app"
                ? app
                : input.audience === "another-app"
                  ? "another-audience"
                  : ["another-audience", app],
            iss: input.issuer === "account" ? teamDomain : "https://elsewhere.cloudflareaccess.com",
          },
          { owner, teamDomain, audience: input.configured ? app : "" },
        );
        const served =
          input.configured &&
          input.email !== "someone-else" &&
          input.audience !== "another-app" &&
          input.issuer === "account";
        expect(problems.length === 0).toBe(served);
      }),
  ),
});
