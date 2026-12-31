import { isDeepStrictEqual, parseArgs } from "node:util";
import { Config, Effect, FileSystem, Option, Path } from "effect";
import { deployBundlesSetting } from "../contracts/deploy-bundles.ts";
import { productionStage, stageName } from "./stage.ts";

export { incidentSettings } from "./production-settings.ts";

export const productionRefusal =
  "Deploy v2 through the Cloud deploy workflow in GitHub Actions or follow the incident runbook during a GitHub outage.";

export const cloudDeployJob = (env: NodeJS.ProcessEnv) =>
  env.GITHUB_ACTIONS === "true" &&
  env.GITHUB_JOB === "deploy" &&
  /^\d+$/u.test(env.GITHUB_RUN_ID ?? "");

export const packageDeployRefused = (args: string[], env: NodeJS.ProcessEnv) => {
  const { values } = parseArgs({ args, strict: false, options: { stage: { type: "string" } } });
  return (values.stage ?? env.ALCHEMY_STAGE) === productionStage && !cloudDeployJob(env);
};

export const planArguments = (stage: string) => [
  "deploy",
  "--stage",
  stage,
  "--yes",
  "--no-input",
  "--dry-run",
  "--detect-drift",
  "--detailed",
];

export const receiptSetting = "EXECUTOR_LOCAL_BUILD_RECEIPT";
export const receiptFile = ".local-build-receipt";

export const checkCloudDeploy = (
  env: NodeJS.ProcessEnv,
  platform = process.platform,
  args = process.argv.slice(2),
) =>
  Effect.gen(function* () {
    if (Option.getOrUndefined(yield* stageName) !== productionStage || cloudDeployJob(env)) return;
    if (
      args[0] === "logs" ||
      args[0] === "plan" ||
      isDeepStrictEqual(args, planArguments(productionStage))
    )
      return;
    const directory = yield* Config.String(deployBundlesSetting).pipe(Config.option);
    const receipt = env[receiptSetting];
    if (platform === "darwin" && receipt && Option.isSome(directory)) {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const file = path.join(directory.value, receiptFile);
      const issued = yield* fs.readFileString(file).pipe(Effect.option);
      if (Option.getOrUndefined(issued) === receipt) {
        yield* fs.remove(file);
        return;
      }
    }
    return yield* Effect.die(new Error(productionRefusal));
  });
