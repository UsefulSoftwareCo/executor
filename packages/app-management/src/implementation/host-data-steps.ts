import { Clock, Config, Effect } from "effect";
import type { DataStepJournal } from "../contracts/data-steps.ts";
import { runDataSteps } from "./data-steps.ts";
import {
  storedOAuthClientsStep,
  storedOAuthClientsStepName,
  type StoredOAuthClientsHost,
} from "./stored-oauth-clients.ts";
import { localOwnersStep, localOwnersStepName, type LocalOwnersHost } from "./local-owners.ts";
import {
  oauthClientsByIssuerStep,
  oauthClientsByIssuerStepName,
  savedOAuthClientsByIssuerStep,
  savedOAuthClientsByIssuerStepName,
  type OAuthClientsByIssuerHost,
} from "./oauth-clients-by-issuer.ts";
import {
  profileAppCopiesStep,
  profileAppCopiesStepName,
  type ProfileAppCopiesHost,
} from "./profile-app-copies.ts";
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

export type DataStepHost = StoredOAuthClientsHost &
  LocalOwnersHost &
  OAuthClientsByIssuerHost &
  ProfileAppCopiesHost &
  AppsHostContractRebuildHost;

type ListingHost = Pick<DataStepHost, "appsHostContractRebuild">;

type ListedStep =
  | {
      readonly name: string;
      readonly step: (host: DataStepHost, name: string) => DataStep<SqlClient.SqlClient>;
      readonly listed?: (host: ListingHost) => boolean;
    }
  | {
      readonly name: string;
      readonly local: (
        host: DataStepHost,
        owners: NonNullable<LocalOwnersHost["localOwners"]>,
      ) => DataStep<SqlClient.SqlClient>;
    };

const listedSteps: ReadonlyArray<ListedStep> = [
  { name: storedOAuthClientsStepName, step: storedOAuthClientsStep },
  { name: localOwnersStepName, local: (host, owners) => localOwnersStep(host.executor, owners) },
  { name: oauthClientsByIssuerStepName, step: oauthClientsByIssuerStep },
  { name: savedOAuthClientsByIssuerStepName, step: savedOAuthClientsByIssuerStep },
  { name: profileAppCopiesStepName, step: profileAppCopiesStep },
  {
    name: appsHostContractRebuildStepName,
    step: appsHostContractRebuildStep,
    listed: (host) => host.appsHostContractRebuild !== undefined,
  },
];

export const hostDataSteps = (host: DataStepHost): ReadonlyArray<DataStep<SqlClient.SqlClient>> =>
  listedSteps.flatMap((listed) =>
    "step" in listed
      ? listed.listed === undefined || listed.listed(host)
        ? [listed.step(host, listed.name)]
        : []
      : host.localOwners === undefined
        ? []
        : [listed.local(host, host.localOwners)],
  );

export const hostDataStepNames = (host: ListingHost & Pick<DataStepHost, "localOwners">) =>
  listedSteps.flatMap((listed) =>
    "step" in listed
      ? listed.listed === undefined || listed.listed(host)
        ? [listed.name]
        : []
      : host.localOwners !== undefined
        ? [listed.name]
        : [],
  );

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

export const runStartupDataSteps = <Journal extends DataStepJournal>(
  host: DataStepHost & (Journal extends "private_local" ? Required<LocalOwnersHost> : unknown),
  journal: Journal,
) =>
  Effect.gen(function* () {
    const mode = yield* startupDataStepMode;
    const report = `startup-${yield* Clock.currentTimeMillis}`;
    const steps = hostDataSteps(host);
    const run = (some: ReadonlyArray<DataStep<SqlClient.SqlClient>>) =>
      runDataSteps(some, { journal, mode, report, exclusive: true }).pipe(
        Effect.tap(({ status }) =>
          mode === "apply" && status === "pending"
            ? Effect.logWarning("Data steps left items to retry; the next start retries them", {
                steps: some.map((step) => step.name),
              })
            : Effect.void,
        ),
      );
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
