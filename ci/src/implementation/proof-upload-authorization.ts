import { Effect, Layer, Schema } from "effect";
import { SecureRandom, Signature } from "effect/crypto";
import { Jwks, Jwt } from "effect/jose";
import type { ProofManifest } from "../contracts/proof-manifest.ts";
import {
  GithubOidcClaims,
  githubOidcIssuer,
  proofOidcAudience,
  proofUploadPolicy,
  type PendingBundle,
} from "../contracts/proof-store.ts";

export class UploadRefused extends Schema.TaggedError<UploadRefused>()("UploadRefused", {
  status: Schema.Literals([401, 403]),
  reasons: Schema.Array(Schema.String),
}) {}

const cryptoLayer = Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto));

export const verifyGithubOidcToken = (
  token: string,
  keySet: Jwks.KeySet,
  expected: { readonly audience: string; readonly maxTokenAgeSeconds: number } = {
    audience: proofOidcAudience,
    maxTokenAgeSeconds: proofUploadPolicy.maxTokenAgeSeconds,
  },
) =>
  Effect.gen(function* () {
    const keys = yield* Jwks.makeLocal(keySet);
    const verified = yield* Jwt.verifyWithKeySet(GithubOidcClaims, token, {
      issuer: githubOidcIssuer,
      audience: expected.audience,
      algorithms: ["RS256"],
      clockTolerance: "60 seconds",
      maxTokenAge: `${expected.maxTokenAgeSeconds} seconds`,
      requiredClaims: ["exp", "iat"],
    }).pipe(Effect.provideService(Jwks.Jwks, keys));
    return verified.claims;
  }).pipe(
    Effect.provide(cryptoLayer),
    Effect.mapError(
      (error) =>
        new UploadRefused({
          status: 401,
          reasons: [`The GitHub OIDC token was not accepted: ${error.message}`],
        }),
    ),
  );

const repositoryProblems = (claims: GithubOidcClaims) => {
  const problems: Array<string> = [];
  if (claims.repository !== proofUploadPolicy.repository)
    problems.push(`repository ${claims.repository} may not upload proof`);
  if (claims.repository_id !== proofUploadPolicy.repositoryId)
    problems.push(`repository id ${claims.repository_id} may not upload proof`);
  if (claims.repository_owner_id !== proofUploadPolicy.repositoryOwnerId)
    problems.push(`repository owner id ${claims.repository_owner_id} may not upload proof`);
  if (claims.runner_environment !== "github-hosted")
    problems.push(`runner environment ${claims.runner_environment} may not upload proof`);
  return problems;
};

const workflowAt = (claims: GithubOidcClaims, workflows: ReadonlyArray<string>) =>
  workflows.some(
    (workflow) =>
      claims.job_workflow_ref ===
      `${proofUploadPolicy.workflowPrefix}${workflow.slice(".github/workflows/".length)}@${claims.ref}`,
  );

export const creationProblems = (
  claims: GithubOidcClaims,
  manifest: ProofManifest,
): ReadonlyArray<string> => {
  const problems = repositoryProblems(claims);
  if (manifest.repository !== proofUploadPolicy.repository)
    problems.push(`the manifest names repository ${manifest.repository}`);
  if (claims.run_id !== manifest.run.id)
    problems.push(`the token is for run ${claims.run_id}, the manifest for run ${manifest.run.id}`);
  if (claims.run_attempt !== String(manifest.run.attempt))
    problems.push(
      `the token is for attempt ${claims.run_attempt}, the manifest for attempt ${manifest.run.attempt}`,
    );
  if (claims.sha !== manifest.commits.tested)
    problems.push(
      `the run tested ${claims.sha}, the manifest claims ${manifest.commits.tested} was tested`,
    );
  if (claims.ref !== manifest.run.ref)
    problems.push(`the run is for ${claims.ref}, the manifest for ${manifest.run.ref}`);
  if (claims.event_name !== manifest.run.event)
    problems.push(`the run event is ${claims.event_name}, the manifest says ${manifest.run.event}`);
  const subject = manifest.subject;
  if (subject._tag === "PullRequest") {
    if (claims.event_name !== "pull_request")
      problems.push(`proof for a pull request must come from a pull_request run`);
    if (claims.ref !== `refs/pull/${subject.number}/merge`)
      problems.push(`the run is for ${claims.ref}, not pull request ${subject.number}`);
    if (!workflowAt(claims, proofUploadPolicy.pullRequestWorkflows))
      problems.push(`workflow ${claims.job_workflow_ref} may not publish pull request proof`);
  } else if (subject._tag === "Mainline") {
    if (claims.event_name !== "push")
      problems.push(`default-branch proof must come from a push run`);
    if (
      !proofUploadPolicy.mainlineBranches.some(
        (branch) => subject.branch === branch && claims.ref === `refs/heads/${branch}`,
      )
    )
      problems.push(`the run on ${claims.ref} may not publish default-branch proof`);
    if (manifest.commits.head !== manifest.commits.tested)
      problems.push(`default-branch proof must test its head commit`);
    if (!workflowAt(claims, proofUploadPolicy.mainlineWorkflows))
      problems.push(`workflow ${claims.job_workflow_ref} may not publish default-branch proof`);
  } else problems.push(`the run on ${claims.ref} may not publish a rehearsal: no branch may`);
  return problems;
};

export const continuationProblems = (
  claims: GithubOidcClaims,
  pending: PendingBundle,
): ReadonlyArray<string> => {
  const problems = repositoryProblems(claims);
  if (claims.run_id !== pending.runId || claims.run_attempt !== pending.runAttempt)
    problems.push(`only run ${pending.runId}/${pending.runAttempt} may add to this bundle`);
  return problems;
};
