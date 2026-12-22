import { Config, Effect, Option, Redacted, Result } from "effect";
import { managedBrowserSettings } from "@executor-js/sdk/workerd";
import { DeploySettingRejected } from "./deploy-settings.ts";
import { browserSecretSetting, browserUrlSetting } from "./managed-browser.ts";

export const deployedBrowser = Effect.gen(function* () {
  const url = yield* Config.String(browserUrlSetting).pipe(Config.option, Effect.orDie);
  const secret = yield* Config.Redacted(browserSecretSetting).pipe(Config.option, Effect.orDie);
  const settings = managedBrowserSettings(
    Option.getOrUndefined(url),
    Option.getOrUndefined(Option.map(secret, Redacted.value)),
    { allowLoopbackHttp: false },
  );
  if (Result.isFailure(settings))
    return yield* Effect.die(
      new DeploySettingRejected({ message: `${settings.failure} Nothing was deployed.` }),
    );
  return settings.success;
});
