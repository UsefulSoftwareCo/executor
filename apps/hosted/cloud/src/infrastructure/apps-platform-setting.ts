import { AlchemyContext } from "alchemy/AlchemyContext";
import { Config, Effect, Option } from "effect";
import { DeploySettingRejected } from "./deploy-settings.ts";
import { productionStage, stageName, testStage } from "./stage.ts";

export const appsPlatformSetting = "EXECUTOR_APPS_PLATFORM";

export const appsPlatformRefusal = (
  stage: string | undefined,
  test: boolean,
  development: boolean,
): string | undefined =>
  stage === productionStage || (!development && !test)
    ? `${appsPlatformSetting} is set on stage "${stage ?? "unknown"}". New-format apps on Cloud ` +
      "are built on test stages and in local development only; production needs the owner's " +
      "explicit word, and its tables are not created until then. Nothing was deployed."
    : undefined;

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
    if (!requested) return false;
    const stage = Option.getOrUndefined(yield* stageName);
    const refusal = appsPlatformRefusal(stage, Option.isSome(yield* testStage), yield* development);
    if (refusal !== undefined) return yield* new DeploySettingRejected({ message: refusal });
    return true;
  });

export const appsPlatformEnabled = appsPlatformDecision(
  Effect.gen(function* () {
    return (yield* AlchemyContext).dev;
  }),
);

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
