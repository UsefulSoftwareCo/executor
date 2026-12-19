import { createHmac } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Config, ConfigProvider, Effect, Option, Redacted, Result } from "effect";
import { managedBrowserSettings } from "@executor-js/sdk/node";
import { browserTenant, startBrowserHost } from "@executor-js/browser";

const installed = () => {
  const app = "Executor Browse.app/Contents/MacOS/Executor Browse";
  return (
    process.platform === "darwin"
      ? [join("/Applications", app), join(homedir(), "Applications", app)]
      : ["/opt/browse/executor-browse", join(homedir(), ".local/bin/executor-browse")]
  ).find((path) => existsSync(path));
};

const invalid = (message: string) =>
  new Config.ConfigError(new ConfigProvider.SourceError({ message }));

export const managedBrowserConfig = (
  directory: string,
  encryptionKey: Redacted.Redacted<string>,
  port: number,
) =>
  Effect.gen(function* () {
    const url = yield* Config.String("EXECUTOR_BROWSER_URL").pipe(Config.option);
    const secret = yield* Config.Redacted("EXECUTOR_BROWSER_SECRET").pipe(Config.option);
    const settings = managedBrowserSettings(
      Option.getOrUndefined(url),
      Option.getOrUndefined(Option.map(secret, Redacted.value)),
      { allowLoopbackHttp: true },
    );
    if (Result.isFailure(settings)) return yield* Effect.fail(invalid(settings.failure));
    if (settings.success) return settings.success;
    const executablePath =
      Option.getOrUndefined(
        yield* Config.NonEmptyString("EXECUTOR_BROWSE_BIN").pipe(Config.option),
      ) ?? installed();
    if (!executablePath) return undefined;
    const stateDirectory = yield* Config.NonEmptyString("BROWSER_STATE_DIR").pipe(
      Config.withDefault(join(directory, "browser")),
    );
    const configured = yield* Config.Redacted("BROWSER_TENANT").pipe(Config.option);
    const key = yield* Config.Redacted("BROWSER_SNAPSHOT_KEY").pipe(Config.option);
    const snapshotKey = Option.isSome(key)
      ? Redacted.value(key.value)
      : createHmac("sha256", Redacted.value(encryptionKey))
          .update("executor.local.browser.snapshots.v1")
          .digest("hex");
    const automatic = yield* Config.String("BROWSER_AUTO_PROFILES").pipe(Config.withDefault("0"));
    const partitionProxies = yield* Config.String("BROWSER_PARTITION_PROXIES").pipe(
      Config.withDefault("0"),
    );
    const host = yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: () =>
          startBrowserHost({
            executablePath,
            stateDirectory,
            watcherTarget: { origin: "http://127.0.0.1:" + port },
            partitionProxies: partitionProxies === "1",
            scope: {
              mode: "local",
              tenant: browserTenant(
                snapshotKey,
                Option.getOrUndefined(Option.map(configured, Redacted.value)),
                automatic === "1",
              ),
            },
          }),
        catch: () =>
          invalid("Could not start the embedded browser. Check browser settings and snapshot key."),
      }),
      (host) => Effect.promise(() => host.close()),
    );
    return host.settings;
  });
