import { AppManagementHost } from "@executor-js/app-management";
import { appsHostPlane } from "@executor-js/apps-host/portable";
import {
  appsHostContractRebuildStepName,
  catalogCopyRebuildScope,
  catalogCopyRebuildStepName,
  hostDataSteps,
  runDataSteps,
  type AgentGrantExpiry,
  type DataStepRun,
} from "@executor-js/app-management/data-steps";
import { GroupDatabase } from "@executor-js/hosted-server/groups";
import {
  executorDefaultRedeployed,
  hostedAppCopies,
  ScheduleWakeup,
} from "@executor-js/hosted-server";
import { Clock, Config, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { cloudBlobs } from "./blobs.ts";
import { jobUnitCounts } from "../contracts/job-outcome.ts";

const tickBudgetMs = 20_000;

const catalogCopyRebuildPace = 2;

const catalogCopyRebuildPasses = 24;

const appsHostContractRebuildPace = 2;

const appsHostContractRebuildPasses = 24;

const reviewedThrough = "2_app_framework_pin_catch_up";

const removedAfterProductionApplied = new Set([
  "14_public_listing_icons",
  "15_migrate_public_listings_to_atproto",
]);

const stepNumber = (name: string) => Number.parseInt(name, 10);

const appliedThrough = (steps: ReadonlyArray<{ readonly name: string }>, named: string) =>
  removedAfterProductionApplied.has(named)
    ? steps.findLastIndex((step) => stepNumber(step.name) < stepNumber(named))
    : steps.findIndex((step) => step.name === named);

const tickOutcome = (...runs: ReadonlyArray<DataStepRun>) =>
  jobUnitCounts(
    runs.reduce((total, run) => total + run.attempted, 0),
    runs.reduce((total, run) => total + run.failed, 0),
    "DataStepItemFailed",
  );

const scopeFrom = (config: Config.Config<string>, name: string) =>
  Effect.gen(function* () {
    const text = yield* config.pipe(Config.withDefault(""));
    return yield* catalogCopyRebuildScope(text).pipe(
      Effect.catchTag("CatalogCopyRebuildScopeInvalid", (error) =>
        Effect.logError(`${name} cannot be read`, error.token).pipe(
          Effect.andThen(catalogCopyRebuildScope("")),
        ),
      ),
    );
  });

const paceFrom = (config: Config.Config<string>, fallback: number) =>
  config.pipe(
    Config.withDefault(""),
    Config.map((text) => (/^\d+$/u.test(text) ? Number(text) : fallback)),
  );

export const cloudDataSteps = (agentGrants: AgentGrantExpiry) =>
  Effect.gen(function* () {
    const mode = yield* Config.Literals(["report", "apply"], "CLOUD_DATA_STEPS").pipe(
      Config.withDefault("report" as const),
    );
    const report = yield* Config.NonEmptyString("CLOUD_DATA_STEPS_REPORT").pipe(
      Config.withDefault("cloud"),
    );
    const named = yield* Config.String("CLOUD_DATA_STEPS_APPLY_THROUGH").pipe(
      Config.withDefault(""),
    );
    const applyThrough = named === "" ? reviewedThrough : named;
    const scope = yield* scopeFrom(
      Config.String("CLOUD_CATALOG_COPY_REBUILD_SCOPE"),
      "CLOUD_CATALOG_COPY_REBUILD_SCOPE",
    );
    const pace = yield* paceFrom(
      Config.String("CLOUD_CATALOG_COPY_REBUILD_PACE"),
      catalogCopyRebuildPace,
    );
    const contractScope = yield* scopeFrom(
      Config.String("CLOUD_APPS_HOST_CONTRACT_REBUILD_SCOPE"),
      "CLOUD_APPS_HOST_CONTRACT_REBUILD_SCOPE",
    );
    const contractPace = yield* paceFrom(
      Config.String("CLOUD_APPS_HOST_CONTRACT_REBUILD_PACE"),
      appsHostContractRebuildPace,
    );
    const blobs = yield* cloudBlobs;
    return Effect.gen(function* () {
      const wake = yield* ScheduleWakeup;
      const { executor } = yield* Effect.flatten(AppManagementHost);
      const sql = yield* Effect.flatten(GroupDatabase);
      const deadline = (yield* Clock.currentTimeMillis) + tickBudgetMs;
      const catalogRebuildActive =
        mode === "report" ||
        applyThrough === catalogCopyRebuildStepName ||
        scope.all ||
        scope.owners.size > 0 ||
        scope.apps.size > 0;
      const contractRebuildActive =
        mode === "report" ||
        applyThrough === appsHostContractRebuildStepName ||
        contractScope.all ||
        contractScope.owners.size > 0 ||
        contractScope.apps.size > 0;
      const plane = contractRebuildActive ? appsHostPlane(executor) : undefined;
      const steps = hostDataSteps({
        executor,
        blobs,
        agentGrants,
        executorAppRedeployed: executorDefaultRedeployed(wake),
        appCopies: hostedAppCopies(executor),
        ...(catalogRebuildActive
          ? {
              catalogCopyRebuild: {
                rebuilt: () => wake,
                scope,
                pace,
                passes: catalogCopyRebuildPasses,
              },
            }
          : {}),
        ...(plane === undefined
          ? {}
          : {
              appsHostContractRebuild: {
                plane,
                scope: contractScope,
                pace: contractPace,
                passes: appsHostContractRebuildPasses,
              },
            }),
      });
      const run = (selected: typeof steps, selectedMode: typeof mode) =>
        runDataSteps(selected, {
          journal: "private_hosted",
          mode: selectedMode,
          report,
          exclusive: false,
          deadline,
        }).pipe(Effect.provideService(SqlClient.SqlClient, sql));
      if (mode === "report") return tickOutcome(yield* run(steps, "report"));
      const through = appliedThrough(steps, applyThrough);
      if (through < 0) {
        yield* Effect.logError("CLOUD_DATA_STEPS_APPLY_THROUGH names no data step", applyThrough);
        return tickOutcome(yield* run(steps, "report"));
      }
      const applied = yield* run(steps.slice(0, through + 1), "apply");
      return applied.status === "complete"
        ? tickOutcome(applied, yield* run(steps.slice(through + 1), "report"))
        : tickOutcome(applied);
    }).pipe(
      Effect.withSpan("job.data-steps", {
        attributes: {
          "data_step.mode": mode,
          "data_step.apply_through": applyThrough,
          "data_step.catalog_rebuild_run": scope.run,
          "data_step.catalog_rebuild_pace": pace,
          "data_step.contract_rebuild_run": contractScope.run,
          "data_step.contract_rebuild_pace": contractPace,
        },
      }),
    );
  }).pipe(Effect.orDie);
