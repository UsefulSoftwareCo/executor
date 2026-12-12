import { RuntimeContext } from "alchemy";
import { Effect } from "effect";
import { objectHosts, objectProbeName, type WorkerReport } from "../contracts/release.ts";
import { appDataSupervisors } from "./app-data.ts";
import { AppDomainCoordinator, domainCoordinatorName } from "./app-domains.ts";
import { AppDomainController } from "./app-domain-controller-worker.ts";
import { ArtifactsCredentials } from "./artifacts-credentials-worker.ts";
import { ArtifactsTokenCoordinator } from "./artifacts-tokens.ts";
import { BrowserBridge } from "./browser-bridge-worker.ts";
import { BrowserChannel } from "./browser-channel.ts";

const asked = (report: () => Effect.Effect<WorkerReport, unknown, RuntimeContext>) =>
  Effect.suspend(report).pipe(Effect.provide(RuntimeContext.phantom));

export const objectBuildReporters = Effect.gen(function* () {
  const supervisors = yield* appDataSupervisors;
  const tokens = yield* ArtifactsTokenCoordinator.from(ArtifactsCredentials);
  const domains = yield* AppDomainCoordinator.from(AppDomainController);
  const browsers = yield* BrowserChannel.from(BrowserBridge);
  return {
    AppDataSupervisor: asked(() => supervisors.getByName(objectProbeName).build()),
    ArtifactsTokenCoordinator: asked(() => tokens.getByName(objectProbeName).build()),
    AppDomainCoordinator: asked(() => domains.getByName(domainCoordinatorName).build()),
    BrowserChannel: asked(() => browsers.getByName(objectProbeName).build()),
  } satisfies Record<keyof typeof objectHosts, Effect.Effect<WorkerReport, unknown>>;
});
