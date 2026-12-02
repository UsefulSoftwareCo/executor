import { Config, Console, Effect, FileSystem, Option, Path } from "effect";
import { workersDirectory } from "@executor-js/hosted-cloud/deploy-bundles";
import type { DeployRecord } from "../contracts/deploy.ts";
import { run } from "./run.ts";

const mappedWorkers = ["Api", "AppPages", "McpServer"] as const;

const sentrySettings = Effect.gen(function* () {
  if (!(yield* Config.Boolean("SENTRY_ENABLED").pipe(Config.withDefault(false))))
    return Option.none();
  return Option.some({
    SENTRY_AUTH_TOKEN: yield* Config.NonEmptyString("SENTRY_AUTH_TOKEN"),
    SENTRY_ORG: yield* Config.NonEmptyString("SENTRY_ORG"),
    SENTRY_PROJECT: yield* Config.NonEmptyString("SENTRY_PROJECT"),
    SENTRY_URL: yield* Config.String("SENTRY_URL").pipe(Config.withDefault("https://sentry.io")),
  });
});

export const followUp = (record: DeployRecord, bundles: string) =>
  Effect.gen(function* () {
    const sentry = yield* sentrySettings;
    if (Option.isNone(sentry)) {
      yield* Console.log("Sentry is not enabled for this stage; no release markers to send.");
      return;
    }
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const sentryCli = (args: ReadonlyArray<string>) =>
      run("follow-up", "bunx", ["--no-install", "sentry-cli", ...args], { env: sentry.value });
    const changed = mappedWorkers.filter((id) => record.workers[id]?.release === record.commit);
    yield* sentryCli(["releases", "new", record.commit]);
    for (const id of changed) {
      const directory = path.join(bundles, workersDirectory, id);
      if (yield* fs.exists(directory))
        yield* sentryCli([
          "sourcemaps",
          "upload",
          "--release",
          record.commit,
          "--url-prefix",
          "/",
          directory,
        ]);
    }
    yield* sentryCli(["releases", "finalize", record.commit]);
    yield* sentryCli(["releases", "deploys", record.commit, "new", "-e", record.stage]);
  });
