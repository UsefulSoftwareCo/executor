import { randomUUID } from "node:crypto";
import { Console, Effect, FileSystem, Path, Redacted } from "effect";
import { Prompt } from "effect/cli";
import { deployBundlesSetting } from "@executor-js/hosted-cloud/deploy-bundles";
import { productionStage } from "@executor-js/hosted-cloud/stage";
import {
  cloudDeployJob,
  incidentSettings,
  productionRefusal,
  receiptFile,
} from "@executor-js/hosted-cloud/production-deploy";
import { DeployRefused, type DeployRequest } from "../contracts/deploy.ts";

const outputs = [
  "packages/apps/dist",
  "apps/hosted/cloud/.generated",
  "apps/hosted/cloud/web/dist",
  "apps/marketing/dist",
  "apps/docs/dist",
];

const nonOperatorSessions = [
  "AI_AGENT",
  "CLAUDECODE",
  "CODEX_THREAD_ID",
  "OPENCODE",
  "SSH_CONNECTION",
];

const terminal = {
  interactive: process.stdin.isTTY === true && process.stdout.isTTY === true,
  answer: Prompt.Hidden({
    message: 'GitHub outage. Type "deploy v2" to rebuild locally and deploy to production',
  }),
};

export const prepareDeploy = <A, E, R>(
  request: DeployRequest,
  root: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  build: (directory: string) => Effect.Effect<A, E, R>,
  confirmation = terminal,
) =>
  Effect.gen(function* () {
    if (!request.githubOutage) {
      if (request.stage === productionStage && !cloudDeployJob(env))
        return yield* new DeployRefused({ message: productionRefusal });
      return null;
    }
    if (request.stage !== productionStage)
      return yield* new DeployRefused({
        message: "The GitHub outage switch is only for v2.",
      });
    if (
      request.artifactRun ||
      request.bundles !== null ||
      env[deployBundlesSetting] !== undefined ||
      env.EXECUTOR_APPS_FRAMEWORK !== undefined
    )
      return yield* new DeployRefused({
        message:
          "Remove --from-artifacts, --bundles, EXECUTOR_DEPLOY_BUNDLES and EXECUTOR_APPS_FRAMEWORK so the incident deploy can build locally.",
      });

    const missing = incidentSettings.filter((name) => !env[name]?.trim());
    if (missing.length > 0)
      return yield* new DeployRefused({
        message: `Production settings ${missing.join(", ")} are missing, so use cloud rollback to reactivate existing versions without GitHub.`,
      });
    if (platform !== "darwin")
      return yield* new DeployRefused({
        message: "Rebuild v2 on your own Mac during a GitHub outage or use cloud rollback.",
      });

    const declined = new DeployRefused({
      message:
        "Confirm the production rebuild in a local terminal outside an agent session or use cloud rollback.",
    });
    if (
      !confirmation.interactive ||
      env.CI === "true" ||
      env.GITHUB_ACTIONS === "true" ||
      nonOperatorSessions.some((name) => env[name] !== undefined)
    )
      return yield* declined;
    const answer = yield* confirmation.answer.pipe(Effect.mapError(() => declined));
    if (Redacted.value(answer) !== "deploy v2") return yield* declined;

    yield* Console.log(
      "GitHub outage. Removing old outputs and rebuilding all v2 bundles from scratch on this Mac.",
    );
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "executor-incident-" });
    const directory = path.join(scratch, "bundles");
    for (const output of outputs)
      yield* fs.remove(path.join(root, output), { recursive: true, force: true });
    yield* build(directory);
    const receipt = randomUUID();
    yield* fs.writeFileString(path.join(directory, receiptFile), receipt);
    return { directory, receipt };
  });
