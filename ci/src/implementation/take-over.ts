import { Config, Console, Effect, Path } from "effect";
import type { DeployRequest } from "../contracts/deploy.ts";
import { repositoryRoot } from "./bundles.ts";
import { run } from "./run.ts";

const tipSetting = "EXECUTOR_DEPLOY_TIP";

export const tipTakenOver = Config.String(tipSetting).pipe(
  Config.option,
  Effect.map((tip) => (tip._tag === "Some" ? tip.value : null)),
  Effect.orDie,
);

const deployArguments = (request: DeployRequest) => [
  "cloud",
  "deploy",
  "--stage",
  request.stage,
  "--branch",
  request.branch,
  ...(request.artifactRun ? ["--from-artifacts"] : []),
  ...(request.bundles === null ? [] : ["--bundles", request.bundles]),
  ...(request.landedAt === null ? [] : ["--landed-at", request.landedAt]),
  ...(request.recordFile === null ? [] : ["--record-file", request.recordFile]),
];

// external: a running program keeps the modules it has loaded, and Bun and Node read the others from the checkout, which now
// holds the tip. Only a new process runs the tip's own code, and it needs the packages of the tip's lockfile first.
export const deployInNewProgram = (request: DeployRequest, tip: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const cwd = yield* path.fromFileUrl(repositoryRoot);
    yield* run(
      "confirm",
      "bun",
      ["install", "--frozen-lockfile", "--filter", "@executor-js/ci", "--ignore-scripts"],
      { cwd },
    );
    yield* Console.log(`Starting the deploy command of ${tip}.`);
    yield* run("deploy", "node", ["ci/src/cli.ts", ...deployArguments(request)], {
      cwd,
      env: { [tipSetting]: tip },
    });
    return null;
  });
