import { Schema } from "effect";

export const deployBundlesSetting = "EXECUTOR_DEPLOY_BUNDLES";
export const manifestFile = "manifest.json";
export const siteDirectory = "site";
export const workersDirectory = "workers";
export const generatedDirectory = "generated";
export const migrationsProgram = "migrations/migrate.js";
export const appsFrameworkDirectory = "apps-framework";
export const frameworkFile = "framework.json";

export const Sha256 = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));

export const PrebuiltWorker = Schema.Struct({
  main: Schema.NonEmptyString,
  hash: Sha256,
  bytes: Schema.Int,
  compatibility: Schema.Struct({
    date: Schema.NonEmptyString,
    flags: Schema.Array(Schema.String),
  }),
});
export type PrebuiltWorker = typeof PrebuiltWorker.Type;

export const AppsFramework = Schema.Struct({
  version: Schema.NonEmptyString,
  digest: Sha256,
});
export type AppsFramework = typeof AppsFramework.Type;

export const DeployBundleManifest = Schema.Struct({
  format: Schema.Literal(3),
  tree: Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/u)),
  stage: Schema.NonEmptyString,
  site: Schema.Struct({
    hash: Schema.NonEmptyString,
    settings: Schema.Record(Schema.String, Schema.String),
  }),
  workers: Schema.Record(Schema.String, PrebuiltWorker),
  apps: AppsFramework,
  builtAt: Schema.String,
  seconds: Schema.Record(Schema.String, Schema.Number),
});
export type DeployBundleManifest = typeof DeployBundleManifest.Type;

export const deployRecordsBucket = (stage: string) => `executor-next-deploys-${stage}`;

export const workersBundlingTheSite: ReadonlySet<string> = new Set(["Dashboard"]);
export const workersCarryingTheSite: ReadonlySet<string> = new Set([
  "Api",
  "Marketing",
  "Dashboard",
]);
export const workerCarryingTheAppsFramework = "AppCompiler";
