import { Option, Schema } from "effect";
import {
  proofStoreHost,
  proofStoreOrigin,
  proofUploadPolicy,
  type GithubOidcClaims,
} from "./proof-store.ts";
import type { SourceKind, StoredSource } from "./scoreboard.ts";

export const scoreboardPrefix = "scoreboard/";
export const scoreboardSourcesPrefix = `${scoreboardPrefix}sources/`;
export const scoreboardSitePrefix = `${scoreboardPrefix}site/`;
export const scoreboardCurrentSiteKey = `${scoreboardSitePrefix}current.json`;
export const scoreboardSiteRetentionDays = 30;
export const scoreboardPagePath = "/scoreboard/";
export const scoreboardPageUrl = `${proofStoreOrigin}${scoreboardPagePath}`;
export const scoreboardOidcAudience = proofStoreOrigin;

export const scoreboardLimits = {
  maxSourceBytes: 2 * 1024 * 1024,
  maxSiteFileBytes: 5 * 1024 * 1024,
  maxSiteFiles: 50,
} as const;

export const sourceKey = (kind: SourceKind, id: string) =>
  `${scoreboardSourcesPrefix}${kind}/${id}.json`;
export const siteKey = (render: string, path: string) => `${scoreboardSitePrefix}${render}/${path}`;

export const SitePath = Schema.String.check(
  Schema.isPattern(/^(?:[a-z0-9][a-z0-9-]{0,80}\/)?[a-z0-9][a-z0-9.-]{0,80}\.html$/u),
);
export const RenderId = Schema.String.check(Schema.isPattern(/^run-\d{1,20}-\d{1,4}$/u));
export type RenderId = typeof RenderId.Type;

export const CurrentSite = Schema.Struct({
  render: RenderId,
  publishedAt: Schema.String,
  files: Schema.Array(SitePath),
});
export type CurrentSite = typeof CurrentSite.Type;
export const CurrentSiteJson = Schema.fromJsonString(CurrentSite);

export const SourceList = Schema.Struct({
  keys: Schema.Array(Schema.String),
  cursor: Schema.NullOr(Schema.String),
});
export type SourceList = typeof SourceList.Type;

type Rule = {
  readonly workflows: ReadonlyArray<string>;
  readonly pullRequests: boolean;
  readonly branches: ReadonlyArray<string>;
};

const sourceRules: Readonly<Partial<Record<SourceKind, Rule>>> = {
  "gate-report": {
    workflows: ["proof.yml"],
    pullRequests: true,
    branches: proofUploadPolicy.mainlineBranches,
  },
  "flake-event": {
    workflows: ["flake-watch.yml"],
    pullRequests: false,
    branches: ["main"],
  },
  "deploy-record": {
    workflows: ["cloud-deploy.yml"],
    pullRequests: false,
    branches: ["main"],
  },
  "forge-jobs": {
    workflows: ["cloud-deploy.yml", "scoreboard.yml"],
    pullRequests: false,
    branches: ["main"],
  },
  "release-record": {
    workflows: ["release.yml", "release-pipeline.yml"],
    pullRequests: false,
    branches: ["main"],
  },
};

const siteRule: Rule = {
  workflows: ["scoreboard.yml"],
  pullRequests: false,
  branches: ["main"],
};

export const scoreboardWritePolicy = {
  runnerEnvironments: ["github-hosted", "self-hosted"],
  sources: sourceRules,
  site: siteRule,
} as const;

const ruleOf = (kind: SourceKind): Rule | undefined => scoreboardWritePolicy.sources[kind];

const identityProblems = (claims: GithubOidcClaims) => {
  const problems: Array<string> = [];
  if (claims.repository !== proofUploadPolicy.repository)
    problems.push(`repository ${claims.repository} may not write to the scoreboard`);
  if (claims.repository_id !== proofUploadPolicy.repositoryId)
    problems.push(`repository id ${claims.repository_id} may not write to the scoreboard`);
  if (claims.repository_owner_id !== proofUploadPolicy.repositoryOwnerId)
    problems.push(
      `repository owner id ${claims.repository_owner_id} may not write to the scoreboard`,
    );
  if (
    !scoreboardWritePolicy.runnerEnvironments.some((value) => value === claims.runner_environment)
  )
    problems.push(
      `runner environment ${claims.runner_environment} may not write to the scoreboard`,
    );
  return problems;
};

const ruleProblems = (claims: GithubOidcClaims, rule: Rule, what: string) => {
  const problems: Array<string> = [];
  const pullRequest = /^refs\/pull\/\d+\/merge$/u.test(claims.ref);
  const branch = claims.ref.startsWith("refs/heads/")
    ? claims.ref.slice("refs/heads/".length)
    : undefined;
  if (
    pullRequest
      ? !(rule.pullRequests && claims.event_name === "pull_request")
      : branch === undefined || !rule.branches.includes(branch)
  )
    problems.push(`a run on ${claims.ref} may not ${what}`);
  if (
    !rule.workflows.some(
      (workflow) =>
        claims.job_workflow_ref === `${proofUploadPolicy.workflowPrefix}${workflow}@${claims.ref}`,
    )
  )
    problems.push(`workflow ${claims.job_workflow_ref} may not ${what}`);
  return problems;
};

const RunOfGate = Schema.Struct({
  run: Schema.Struct({ id: Schema.String, attempt: Schema.Number }),
});
const RunOfUrl = Schema.Struct({ runUrl: Schema.NullOr(Schema.String) });
const RunOfJobs = Schema.Struct({
  jobs: Schema.NonEmptyArray(Schema.Struct({ run_id: Schema.Number, run_attempt: Schema.Number })),
});
const RunOfRelease = Schema.Struct({ run: Schema.String });
const RunOfFlake = Schema.Struct({
  observed: Schema.Struct({ runUrl: Schema.optionalKey(Schema.String) }),
});

const runInUrl = (url: string | null | undefined) => {
  const match = /\/actions\/runs\/(\d+)(?:\/attempts\/(\d+))?/u.exec(url ?? "");
  return match === null ? undefined : { run: match[1]!, attempt: match[2] };
};

export const recordRunOf = (
  kind: SourceKind,
  body: unknown,
): { readonly run: string; readonly attempt: string | undefined } | undefined => {
  switch (kind) {
    case "gate-report":
      return Option.getOrUndefined(
        Option.map(Schema.decodeUnknownOption(RunOfGate)(body), (report) => ({
          run: report.run.id,
          attempt: String(report.run.attempt),
        })),
      );
    case "deploy-record":
      return runInUrl(Option.getOrUndefined(Schema.decodeUnknownOption(RunOfUrl)(body))?.runUrl);
    case "forge-jobs":
      return Option.getOrUndefined(
        Option.map(Schema.decodeUnknownOption(RunOfJobs)(body), (jobs) => ({
          run: String(jobs.jobs[0].run_id),
          attempt: String(jobs.jobs[0].run_attempt),
        })),
      );
    case "release-record":
      return runInUrl(Option.getOrUndefined(Schema.decodeUnknownOption(RunOfRelease)(body))?.run);
    case "flake-event":
      return runInUrl(
        Option.getOrUndefined(Schema.decodeUnknownOption(RunOfFlake)(body))?.observed.runUrl,
      );
    default:
      return undefined;
  }
};

export const sourceIdPrefix = (claims: GithubOidcClaims) =>
  `run-${claims.run_id}-${claims.run_attempt}-`;

export const sourceWriteProblems = (
  claims: GithubOidcClaims,
  source: StoredSource,
): ReadonlyArray<string> => {
  const problems = identityProblems(claims);
  const rule = ruleOf(source.kind);
  if (rule === undefined) return [...problems, `no pipeline may file a ${source.kind} record`];
  problems.push(...ruleProblems(claims, rule, `file a ${source.kind} record`));
  if (!source.id.startsWith(sourceIdPrefix(claims)))
    problems.push(
      `a record filed by run ${claims.run_id}/${claims.run_attempt} must be named ${sourceIdPrefix(claims)}…`,
    );
  if (source.ref !== claims.ref)
    problems.push(`the record says it ran on ${String(source.ref)}, the run is on ${claims.ref}`);
  if (source.origin.imported !== "no")
    problems.push("a pipeline files its own records, not imported ones");
  const run = recordRunOf(source.kind, source.body);
  if (run === undefined)
    problems.push(`the ${source.kind} record does not name the run it describes`);
  else {
    if (run.run !== claims.run_id)
      problems.push(
        `the record describes run ${run.run}; run ${claims.run_id} may file only its own`,
      );
    if (run.attempt !== undefined && run.attempt !== claims.run_attempt)
      problems.push(
        `the record describes attempt ${run.attempt}; this is attempt ${claims.run_attempt}`,
      );
  }
  return problems;
};

export const siteWriteProblems = (claims: GithubOidcClaims, render: RenderId) => {
  const problems = [
    ...identityProblems(claims),
    ...ruleProblems(claims, scoreboardWritePolicy.site, "publish the scoreboard"),
  ];
  if (render !== `run-${claims.run_id}-${claims.run_attempt}`)
    problems.push(
      `run ${claims.run_id}/${claims.run_attempt} may publish only render run-${claims.run_id}-${claims.run_attempt}`,
    );
  return problems;
};

export const sourceReadProblems = (claims: GithubOidcClaims) => [
  ...identityProblems(claims),
  ...ruleProblems(claims, scoreboardWritePolicy.site, "read the scoreboard's records"),
];

export const scoreboardAccess = {
  applicationName: "Executor CI scoreboard",
  applicationDomain: `${proofStoreHost}/scoreboard`,
  maxSessionSeconds: 24 * 60 * 60,
} as const;

export const scoreboardSignInBindings = {
  owner: "SCOREBOARD_OWNER",
  teamDomain: "SCOREBOARD_ACCESS_TEAM",
  audience: "SCOREBOARD_ACCESS_AUDIENCE",
} as const;

export type SignInExpectation = {
  readonly owner: string;
  readonly teamDomain: string;
  readonly audience: string;
};

export const accessCertsOf = (teamDomain: string) => `${teamDomain}/cdn-cgi/access/certs`;

export const AccessClaims = Schema.Struct({
  email: Schema.String,
  aud: Schema.Union([Schema.String, Schema.Array(Schema.String)]),
  iss: Schema.String,
});
export type AccessClaims = typeof AccessClaims.Type;

export const ownerAccessProblems = (claims: AccessClaims, expected: SignInExpectation) => {
  const problems: Array<string> = [];
  if (expected.owner === "" || expected.teamDomain === "" || expected.audience === "")
    problems.push("the scoreboard's sign-in is not configured");
  if (claims.iss !== expected.teamDomain)
    problems.push(`issuer ${claims.iss} is not the account's sign-in`);
  const audiences = typeof claims.aud === "string" ? [claims.aud] : claims.aud;
  if (!audiences.includes(expected.audience))
    problems.push("the sign-in was for another application");
  if (claims.email.toLowerCase() !== expected.owner.toLowerCase())
    problems.push("only the owner may read the scoreboard");
  return problems;
};
