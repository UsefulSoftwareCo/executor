import type { RpcCallError } from "alchemy/Rpc";
import { Effect, Schema } from "effect";

export const releaseBinding = "EXECUTOR_RELEASE";
export const versionBinding = "EXECUTOR_VERSION";
export const keptReleasesSetting = "EXECUTOR_WORKER_RELEASES";
export const buildReportPath = "/health/build";
export const objectsParameter = "objects";
export const objectProbeName = "executor-build-probe";
export const objectHosts = {
  AppDataSupervisor: "AppData",
  ArtifactsTokenCoordinator: "ArtifactsCredentials",
  AppDomainCoordinator: "AppDomainController",
  BrowserChannel: "BrowserBridge",
} as const;

export const WorkerReleases = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.NonEmptyString),
);

export const WorkerIdentity = Schema.Struct({
  release: Schema.String,
  version: Schema.String,
});
export type WorkerIdentity = typeof WorkerIdentity.Type;

export const WorkerReport = Schema.Union([
  WorkerIdentity,
  Schema.Struct({ unavailable: Schema.String }),
]);
export type WorkerReport = typeof WorkerReport.Type;

export const BuildReport = Schema.Struct({
  workers: Schema.Record(Schema.String, WorkerReport),
  objects: Schema.optionalKey(Schema.Record(Schema.String, WorkerReport)),
});
export type BuildReport = typeof BuildReport.Type;

export type BuildReporting = {
  readonly build: () => Effect.Effect<WorkerReport, RpcCallError>;
};

export type ObjectBuildReporting = {
  readonly build: () => Effect.Effect<WorkerReport>;
};

const BoundIdentity = Schema.Struct({
  [releaseBinding]: Schema.String,
  [versionBinding]: Schema.Struct({ id: Schema.String }),
});

export const identityFrom = (environment: unknown) =>
  Schema.decodeUnknownEffect(BoundIdentity)(environment).pipe(
    Effect.map((bound): WorkerReport => ({
      release: bound[releaseBinding],
      version: bound[versionBinding].id,
    })),
    Effect.orElseSucceed((): WorkerReport => ({
      unavailable: `This Worker has no ${releaseBinding} and ${versionBinding} bindings`,
    })),
  );
