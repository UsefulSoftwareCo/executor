import { Clock, Config, Effect } from "effect";
import type { DataStepJournal } from "../contracts/data-steps.ts";
import { runDataSteps } from "./data-steps.ts";
import {
  appsHostContractRebuildScope,
  appsHostContractRebuildStep,
  type AppsHostContractRebuildHost,
} from "./apps-host-contract-rebuild.ts";
import {
  appsHostContractRebuildStepName,
  type AppsHostContractPlane,
  type AppsHostContractRebuildSettings,
} from "../contracts/apps-host-contract-rebuild.ts";
import type { SqlClient } from "effect/sql";
import type { DataStep } from "../contracts/data-steps.ts";

export type DataStepHost = AppsHostContractRebuildHost;

type ListingHost = Pick<DataStepHost, "appsHostContractRebuild">;

interface ListedStep {
  readonly name: string;
  readonly step: (host: DataStepHost, name: string) => DataStep<SqlClient.SqlClient>;
  readonly listed?: (host: ListingHost) => boolean;
}

const listedSteps: ReadonlyArray<ListedStep> = [
  {
    name: appsHostContractRebuildStepName,
    step: appsHostContractRebuildStep,
    listed: (host) => host.appsHostContractRebuild !== undefined,
  },
];

const listedFor = (host: ListingHost) =>
  listedSteps.filter((listed) => listed.listed === undefined || listed.listed(host));

export const hostDataSteps = (host: DataStepHost): ReadonlyArray<DataStep<SqlClient.SqlClient>> =>
  listedFor(host).map((listed) => listed.step(host, listed.name));

export const hostDataStepNames = (host: ListingHost) =>
  listedFor(host).map((listed) => listed.name);

export const startupAppsHostContractRebuild = (
  plane: AppsHostContractPlane | undefined,
): Effect.Effect<AppsHostContractRebuildSettings | undefined> =>
  plane === undefined
    ? Effect.succeed(undefined)
    : appsHostContractRebuildScope("all").pipe(
        Effect.orDie,
        Effect.map((scope) => ({ plane, scope, passes: 3 })),
      );

export const startupDataStepMode = Config.Literals(["report", "apply"], "EXECUTOR_DATA_STEPS").pipe(
  Config.withDefault("apply" as const),
);

const backgroundStepNames: ReadonlySet<string> = new Set([appsHostContractRebuildStepName]);

export const runStepsAtStartup = (
  steps: ReadonlyArray<DataStep<SqlClient.SqlClient>>,
  journal: DataStepJournal,
) =>
  Effect.gen(function* () {
    const mode = yield* startupDataStepMode;
    const report = `startup-${yield* Clock.currentTimeMillis}`;
    return yield* runDataSteps(steps, { journal, mode, report, exclusive: true }).pipe(
      Effect.tap(({ status }) =>
        mode === "apply" && status === "pending"
          ? Effect.logWarning("Data steps left items to retry; the next start retries them", {
              steps: steps.map((step) => step.name),
            })
          : Effect.void,
      ),
    );
  });

export const runStartupDataSteps = (host: DataStepHost, journal: DataStepJournal) =>
  Effect.gen(function* () {
    const steps = hostDataSteps(host);
    const run = (some: ReadonlyArray<DataStep<SqlClient.SqlClient>>) =>
      runStepsAtStartup(some, journal);
    yield* run(steps.filter((step) => !backgroundStepNames.has(step.name)));
    const background = steps.filter((step) => backgroundStepNames.has(step.name));
    if (background.length > 0)
      yield* Effect.forkScoped(
        run(background).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Background data steps failed; the next start retries them", {
              steps: background.map((step) => step.name),
              cause,
            }),
          ),
          Effect.withSpan("data_steps.background"),
        ),
      );
  });
