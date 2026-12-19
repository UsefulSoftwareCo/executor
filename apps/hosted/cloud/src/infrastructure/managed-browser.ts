import * as Cloudflare from "alchemy/Cloudflare";
import { Config, Effect, Option, Redacted, Result, Schema } from "effect";
import { managedBrowserSettings } from "@executor-js/sdk/workerd";
import { DeploySettingRejected } from "./deploy-settings.ts";
const browserUrlSetting = "EXECUTOR_BROWSER_URL";
const browserSecretSetting = "EXECUTOR_BROWSER_SECRET";
const cloudBrowser = (url: string | undefined, secret: string | undefined) =>
  managedBrowserSettings(url, secret, { allowLoopbackHttp: false });

const deployedBrowser = Effect.gen(function* () {
  const url = yield* Config.String(browserUrlSetting).pipe(Config.option, Effect.orDie);
  const secret = yield* Config.Redacted(browserSecretSetting).pipe(Config.option, Effect.orDie);
  const settings = cloudBrowser(
    Option.getOrUndefined(url),
    Option.getOrUndefined(Option.map(secret, Redacted.value)),
  );
  if (Result.isFailure(settings))
    return yield* Effect.die(
      new DeploySettingRejected({ message: `${settings.failure} Nothing was deployed.` }),
    );
  return settings.success;
});
const settingText = Schema.decodeUnknownOption(Schema.String);

const configuredBrowser = (environment: Record<string, unknown>) =>
  Result.getOrUndefined(
    cloudBrowser(
      Option.getOrUndefined(settingText(environment[browserUrlSetting])),
      Option.getOrUndefined(settingText(environment[browserSecretSetting])),
    ),
  );

export const browserSettings = Effect.gen(function* () {
  const worker = yield* Cloudflare.Worker;
  if (!globalThis.__ALCHEMY_RUNTIME__) {
    const browser = yield* deployedBrowser;
    if (browser)
      yield* worker.bind`ManagedBrowser`({
        bindings: [
          { type: "plain_text", name: browserUrlSetting, text: browser.url },
          { type: "secret_text", name: browserSecretSetting, text: browser.secret },
        ],
      });
  }
  const environment = yield* Cloudflare.WorkerEnvironment;
  return () => configuredBrowser(environment);
});
