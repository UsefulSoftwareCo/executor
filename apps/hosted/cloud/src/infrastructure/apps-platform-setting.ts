import { AlchemyContext } from "alchemy/AlchemyContext";
import { Config, Effect, Option, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import {
  namedOrganizationsSetting,
  parseNamedOrganizations,
  type NamedOrganizations,
} from "@executor-js/sdk/core";
import { appsSettingsKeySetting } from "./apps-settings-key.ts";
import { DeploySettingRejected } from "./deploy-settings.ts";
import { productionStage, stageName, testStage } from "./stage.ts";

export const appsPlatformSetting = "EXECUTOR_APPS_PLATFORM";

export const appsPlatformRefusal = (
  stage: string | undefined,
  test: boolean,
  development: boolean,
  named: NamedOrganizations,
): string | undefined => {
  if (stage === productionStage)
    return named.kind === "named"
      ? undefined
      : `${appsPlatformSetting} is on for production without ${namedOrganizationsSetting}: on production new-format apps are available only to the organisations named there, and turning them on for every organisation is refused. Nothing was deployed.`;
  return !development && !test
    ? `${appsPlatformSetting} is set on stage "${stage ?? "unknown"}". New-format apps on Cloud ` +
        "are built on test stages and in local development only; production needs the owner's " +
        "explicit word, and its tables are not created until then. Nothing was deployed."
    : undefined;
};

export const appsPlatformOffRefusal = (
  stage: string | undefined,
  requested: boolean,
  newFormatApps: number,
): string | undefined =>
  stage !== productionStage || requested || newFormatApps === 0
    ? undefined
    : newFormatApps === 1
      ? `${appsPlatformSetting} is off for production while 1 new-format app exists: turning new-format apps off would delete every app host, and with it each new-format app's database and records. Name its organisation again, or remove the app first. The migration stopped this deploy.`
      : `${appsPlatformSetting} is off for production while ${newFormatApps} new-format apps exist: turning new-format apps off would delete every app host, and with it each new-format app's database and records. Name their organisations again, or remove the apps first. The migration stopped this deploy.`;

export const refuseAppsPlatformOffWithApps = Effect.gen(function* () {
  const requested = yield* appsPlatformRequested;
  const stage = Option.getOrUndefined(yield* stageName);
  if (requested || stage !== productionStage) return;
  const sql = yield* SqlClient.SqlClient;
  const [present] = yield* sql<{
    readonly present: boolean;
  }>`select to_regclass('apps_host_formats') is not null as present`;
  if (present?.present !== true) return;
  const [counted] = yield* sql<{
    readonly apps: number | string;
  }>`select count(*) as apps from apps_host_formats where format = 'apps-host'`;
  const refusal = appsPlatformOffRefusal(stage, requested, Number(counted?.apps ?? 0));
  if (refusal !== undefined) return yield* new DeploySettingRejected({ message: refusal });
});

export const namedOrganizationsRequested = Config.String(namedOrganizationsSetting).pipe(
  Config.withDefault(""),
  Effect.catchTag("ConfigError", () =>
    Effect.fail(
      new DeploySettingRejected({ message: `${namedOrganizationsSetting} could not be read.` }),
    ),
  ),
  Effect.flatMap((raw) =>
    parseNamedOrganizations(raw).pipe(
      Effect.mapError((rejected) => new DeploySettingRejected({ message: rejected.message })),
    ),
  ),
);

export const appsPlatformRequested = Effect.gen(function* () {
  const value = yield* Config.String(appsPlatformSetting).pipe(Config.withDefault(""));
  if (value === "true") return true;
  if (value === "false" || value === "") return false;
  return yield* new DeploySettingRejected({
    message: `${appsPlatformSetting} is ${JSON.stringify(value)}; it must be exactly "true" or "false", or unset. The Worker bundles take only "true" as on, so any other spelling would switch on the tables and bindings while the bundles stay today's. Nothing was deployed or migrated.`,
  });
}).pipe(
  Effect.catchTag("ConfigError", () =>
    Effect.fail(
      new DeploySettingRejected({ message: `${appsPlatformSetting} could not be read.` }),
    ),
  ),
);

const appsPlatformDecision = <R>(development: Effect.Effect<boolean, never, R>) =>
  Effect.gen(function* () {
    const requested = yield* appsPlatformRequested;
    const named = yield* namedOrganizationsRequested;
    if (!requested && named.kind === "named")
      return yield* new DeploySettingRejected({
        message: `${namedOrganizationsSetting} names organisations while ${appsPlatformSetting} is off, so it would name them for nothing. Set ${appsPlatformSetting}=true with it, or unset it. Nothing was deployed.`,
      });
    if (!requested) return false;
    const stage = Option.getOrUndefined(yield* stageName);
    const refusal = appsPlatformRefusal(
      stage,
      Option.isSome(yield* testStage),
      yield* development,
      named,
    );
    if (refusal !== undefined) return yield* new DeploySettingRejected({ message: refusal });
    return true;
  });

export const appsPlatformEnabled = appsPlatformDecision(
  Effect.gen(function* () {
    return (yield* AlchemyContext).dev;
  }),
);

export const frontsBuildAppsPlatform = Effect.gen(function* () {
  if (!(yield* appsPlatformEnabled)) return false;
  return (yield* namedOrganizationsRequested).kind !== "named";
});

export const appsPlatformMigrationEnvironment = Effect.gen(function* () {
  if (!(yield* appsPlatformRequested)) return {};
  const organizations = yield* Config.String(namedOrganizationsSetting).pipe(
    Config.withDefault(""),
  );
  const key = yield* Config.Redacted(appsSettingsKeySetting).pipe(Config.option);
  return {
    [appsPlatformSetting]: "true",
    ...(organizations === "" ? {} : { [namedOrganizationsSetting]: organizations }),
    ...(Option.isSome(key) && Redacted.value(key.value) !== ""
      ? { [appsSettingsKeySetting]: key.value }
      : {}),
  };
}).pipe(Effect.orDie);

export const testStageDatabaseFor = "TEST_STAGE_DATABASE_FOR";

export const appsHostTablesAllowed = (place: { readonly development: boolean }) =>
  Effect.gen(function* () {
    const allowed = yield* appsPlatformDecision(Effect.succeed(place.development));
    if (!allowed || place.development) return allowed;
    const stage = yield* testStage;
    if (Option.isNone(stage)) return allowed;
    const named = yield* Config.String(testStageDatabaseFor).pipe(Config.withDefault(""));
    if (named === stage.value.name) return true;
    return yield* new DeploySettingRejected({
      message: `The app host's tables are created on ${stage.value.name} only in the preview database its own deploy gives this migration, which names it in ${testStageDatabaseFor}. This migration is labelled ${stage.value.name} but ${named === "" ? "names no stage's database" : `names ${JSON.stringify(named)}`}, so its database may be another's. Nothing was migrated.`,
    });
  });
