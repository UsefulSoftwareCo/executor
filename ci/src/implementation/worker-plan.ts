import {
  workerCarryingTheAppsFramework,
  workersCarryingTheSite,
} from "@executor-js/hosted-cloud/deploy-bundles";
import { keptReleasesSetting, workerStartsSetting } from "@executor-js/hosted-cloud/release";
import type { DeployedWorker, DeployRecord } from "../contracts/deploy.ts";

export type Deployment = Pick<DeployedWorker, "release" | "start">;
type Manifest = {
  readonly workers: Readonly<Record<string, { readonly hash: string }>>;
  readonly site: { readonly hash: string };
  readonly apps: { readonly digest: string };
};
type Workers = Readonly<Record<string, DeployedWorker>>;

const identityHash = (id: string, worker: string, manifest: Manifest) =>
  [
    worker,
    ...(workersCarryingTheSite.has(id) ? [manifest.site.hash] : []),
    ...(id === workerCarryingTheAppsFramework ? [manifest.apps.digest] : []),
  ].join("+");

export const planWorkers = (plan: {
  readonly manifest: Manifest;
  readonly commit: string;
  readonly start: string | null;
  readonly previous: Workers;
}): Record<string, DeployedWorker> =>
  Object.fromEntries(
    Object.entries(plan.manifest.workers).map(([id, worker]) => {
      const hash = identityHash(id, worker.hash, plan.manifest);
      if (plan.start !== null) return [id, { hash, release: plan.commit, start: plan.start }];
      const before = plan.previous[id];
      if (before === undefined || before.hash !== hash) return [id, { hash, release: plan.commit }];
      const { release, start } = before;
      return [id, { hash, release, ...(start === undefined ? {} : { start }) }];
    }),
  );

export const deployments = (workers: Workers): Record<string, Deployment> =>
  Object.fromEntries(
    Object.entries(workers).map(([id, { release, start }]) => [
      id,
      { release, ...(start === undefined ? {} : { start }) },
    ]),
  );

export const identitySettings = ({
  commit,
  workers,
}: Pick<DeployRecord, "commit" | "workers">): Record<string, string> => {
  const named = Object.entries(workers);
  const starts = named.flatMap(([id, { start }]) => (start === undefined ? [] : [[id, start]]));
  return {
    [keptReleasesSetting]: JSON.stringify(
      Object.fromEntries(
        named.flatMap(([id, { release }]) => (release === commit ? [] : [[id, release]])),
      ),
    ),
    ...(starts.length === 0
      ? {}
      : { [workerStartsSetting]: JSON.stringify(Object.fromEntries(starts)) }),
    EXECUTOR_BUILD_VERSION: commit,
  };
};
