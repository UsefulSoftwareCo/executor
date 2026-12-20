import { randomBytes } from "node:crypto";
import { join } from "node:path";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { signInCloudByEmail, startCloud } from "@executor-js/lab";
import { Config, Console, Effect, FileSystem, Path } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { checkoutLabel } from "../../../../scripts/dev-host.ts";

const developer = "developer@example.com";
const quiet = /alchemy\.phase|durationMs|^\s*[{}]\s*$|^\s*(?:type|name): /u;

const open = (url: string) =>
  Effect.gen(function* () {
    const skip = yield* Config.Boolean("EXECUTOR_NO_OPEN").pipe(Config.withDefault(false));
    if (skip) return;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const command = process.platform === "darwin" ? "open" : "xdg-open";
    yield* spawner
      .exitCode(ChildProcess.make(command, [url], { stdout: "ignore", stderr: "ignore" }))
      .pipe(Effect.ignore);
  });

NodeRuntime.runMain(
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const checkout = path.resolve(
        path.dirname(yield* path.fromFileUrl(new URL(import.meta.url))),
        "../../../..",
      );
      const directory = path.join(checkout, ".local", "cloud-dev", checkoutLabel() ?? "main");
      const signInFile = join(directory, "sign-in.json");
      yield* Console.log(`Starting Executor Cloud in ${directory}`);
      const cloud = yield* startCloud({
        checkout,
        directory,
        logFile: join(directory, "cloud.log"),
        dashboard: "source",
        persistent: true,
        signInFile,
        onLine: (line) => (quiet.test(line) ? Effect.void : Console.log(line)),
      });
      const session = yield* signInCloudByEmail({
        baseUrl: cloud.url,
        email: developer,
        team: "Developer",
        sentBefore: 0,
        nextMail: cloud.mail.next,
      });
      const nonce = randomBytes(24).toString("hex");
      yield* fs.writeFileString(
        signInFile,
        JSON.stringify({
          nonce,
          cookies: session.setCookies,
          location: `/org/${session.organization.slug}/apps`,
        }),
        { mode: 0o600 },
      );
      const link = `${cloud.url}/dev/sign-in/${nonce}`;
      yield* Console.log(
        [
          "",
          `Executor Cloud is ready at ${cloud.url} (${Math.round(cloud.timings.readyMs / 1000)} s).`,
          `Signed in as ${developer} in ${session.organization.slug}: ${link}`,
          `Stand-ins: ${Object.entries(cloud.standIns)
            .map(([name, standIn]) => `${name} ${standIn.url}`)
            .join(", ")}`,
          "Edits to the dashboard reload in the browser; edits to Workers restart them.",
          "",
        ].join("\n"),
      );
      yield* open(link);
      return yield* Effect.never;
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);
