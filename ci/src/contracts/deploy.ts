import { Schema } from "effect";

export const GitObject = Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/u));
export const StageName = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,62}$/u));

export const deployPhases = [
  "confirm",
  "bundles",
  "deploy",
  "probe",
  "rollback",
  "versions",
  "record",
  "follow-up",
  "objects",
] as const;
export const DeployPhase = Schema.Literals(deployPhases);
export type DeployPhase = typeof DeployPhase.Type;

export const PhaseTiming = Schema.Struct({
  phase: DeployPhase,
  startedAt: Schema.String,
  seconds: Schema.Number,
});
export type PhaseTiming = typeof PhaseTiming.Type;

export const BundleSource = Schema.Literals(["prebuilt", "built-at-deploy"]);
export type BundleSource = typeof BundleSource.Type;

export const DeployedWorker = Schema.Struct({
  hash: Schema.String,
  release: GitObject,
  start: Schema.optionalKey(Schema.String),
  script: Schema.optionalKey(Schema.String),
  version: Schema.optionalKey(Schema.String),
});
export type DeployedWorker = typeof DeployedWorker.Type;

export const ObservedWorker = Schema.Struct({
  release: Schema.String,
  version: Schema.String,
  start: Schema.optionalKey(Schema.String),
});

export const ProbeResult = Schema.Struct({
  origins: Schema.Array(Schema.String),
  servingAfterSeconds: Schema.Number,
  attempts: Schema.Int,
  observed: Schema.Record(Schema.String, ObservedWorker),
  unobservable: Schema.Array(Schema.String),
});
export type ProbeResult = typeof ProbeResult.Type;

export const AlchemyResult = Schema.Struct({
  plan: Schema.String,
  changed: Schema.Array(Schema.String),
  resourceSeconds: Schema.Record(Schema.String, Schema.Number),
});
export type AlchemyResult = typeof AlchemyResult.Type;

export const ObservedObject = Schema.Struct({
  release: Schema.String,
  version: Schema.String,
  start: Schema.optionalKey(Schema.String),
  servingAfterSeconds: Schema.Number,
});

export const ObjectsResult = Schema.Struct({
  hosts: Schema.Record(Schema.String, Schema.String),
  adopted: Schema.Record(Schema.String, ObservedObject),
  waiting: Schema.Array(Schema.String),
  servingAt: Schema.NullOr(Schema.String),
  servingAfterSeconds: Schema.NullOr(Schema.Number),
  stoppedBecause: Schema.Literals(["adopted", "timed-out", "superseded"]),
});
export type ObjectsResult = typeof ObjectsResult.Type;

export const DeployOutcome = Schema.Literals(["serving", "superseded", "failed", "rolled-back"]);
export type DeployOutcome = typeof DeployOutcome.Type;

export const DeployRecord = Schema.Struct({
  format: Schema.Literal(2),
  stage: StageName,
  commit: GitObject,
  tree: GitObject,
  settings: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  outcome: DeployOutcome,
  landedAt: Schema.NullOr(Schema.String),
  startedAt: Schema.String,
  servingAt: Schema.NullOr(Schema.String),
  finishedAt: Schema.String,
  bundles: Schema.NullOr(BundleSource),
  phases: Schema.Array(PhaseTiming),
  site: Schema.Struct({ hash: Schema.String }),
  workers: Schema.Record(Schema.String, DeployedWorker),
  alchemy: Schema.NullOr(AlchemyResult),
  probe: Schema.NullOr(ProbeResult),
  objects: Schema.NullOr(ObjectsResult),
  failure: Schema.NullOr(Schema.String),
  rollbackOf: Schema.NullOr(GitObject),
  supersededBy: Schema.NullOr(GitObject),
  runUrl: Schema.NullOr(Schema.String),
});
export type DeployRecord = typeof DeployRecord.Type;

export const DeployRequest = Schema.Struct({
  stage: StageName,
  branch: Schema.NonEmptyString,
  bundles: Schema.NullOr(Schema.String),
  artifactRun: Schema.Boolean,
  githubOutage: Schema.Boolean,
  landedAt: Schema.NullOr(Schema.String),
  recordFile: Schema.NullOr(Schema.String),
});
export type DeployRequest = typeof DeployRequest.Type;

export const BuildRequest = Schema.Struct({
  stage: StageName,
  out: Schema.String,
});
export type BuildRequest = typeof BuildRequest.Type;

export const ProbeRequest = Schema.Struct({
  stage: StageName,
  expected: Schema.Record(Schema.String, GitObject),
  timeoutSeconds: Schema.Number,
});
export type ProbeRequest = typeof ProbeRequest.Type;

export const RollbackRequest = Schema.Struct({
  stage: StageName,
  to: Schema.NullOr(GitObject),
});
export type RollbackRequest = typeof RollbackRequest.Type;

export class DeployRefused extends Schema.TaggedError<DeployRefused>()("DeployRefused", {
  message: Schema.String,
}) {}

export class AncestryUnknown extends Schema.TaggedError<AncestryUnknown>()("AncestryUnknown", {
  message: Schema.String,
}) {}

export class DeployFailed extends Schema.TaggedError<DeployFailed>()("DeployFailed", {
  phase: DeployPhase,
  message: Schema.String,
}) {}

export class ProbeTimedOut extends Schema.TaggedError<ProbeTimedOut>()("ProbeTimedOut", {
  message: Schema.String,
  last: Schema.String,
}) {}

export class VersionsRefused extends Schema.TaggedError<VersionsRefused>()("VersionsRefused", {
  message: Schema.String,
}) {}

export class ServiceCallFailed extends Schema.TaggedError<ServiceCallFailed>()(
  "ServiceCallFailed",
  {
    service: Schema.String,
    message: Schema.String,
    askedToStayAway: Schema.optionalKey(Schema.Boolean),
  },
) {}

export const bundleArtifactName = (stage: string, tree: string) => `cloud-bundles-${stage}-${tree}`;
