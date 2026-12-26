import { Effect, Result } from "effect";
import { configuredManagedBrowser } from "@executor-js/sdk/workerd";
import { DeploySettingRejected } from "./deploy-settings.ts";

export const deployedBrowser = Effect.gen(function* () {
  const settings = yield* configuredManagedBrowser({ allowLoopbackHttp: false }).pipe(Effect.orDie);
  if (Result.isFailure(settings))
    return yield* Effect.die(
      new DeploySettingRejected({ message: `${settings.failure} Nothing was deployed.` }),
    );
  return settings.success;
});
