import { Config, Effect, Option, Schema } from "effect";
import { productionStage, productZone, stageName, testStagePrefix } from "./stage.ts";

export const productionSocialCallbackOrigin = `https://${productZone}`;

export class DeploySettingRejected extends Schema.TaggedError<DeploySettingRejected>()(
  "DeploySettingRejected",
  { message: Schema.String },
) {}

/**
 * `OAUTH_PROXY_PRODUCTION_URL` has one right value, `https://executor.sh`, where production's
 * social sign-ins return. Before the move to `app.executor.sh` it named `https://v2.executor.sh`.
 *
 * Production refuses any other value at startup, because it would proxy its own sign-ins to
 * itself. A test stage sends its Google and GitHub sign-ins through the same address. With the
 * old one the provider returns the person to production under an address production does not
 * trade the code in under, so the sign-in ends on production's sign-in page and never reaches the
 * stage. `test-stage` passes the value itself; a stage deployed another way may leave it unset.
 */
export const oauthProxyUrlCheck = Effect.gen(function* () {
  const stage = Option.getOrUndefined(yield* stageName);
  const configured = yield* Config.String("OAUTH_PROXY_PRODUCTION_URL").pipe(Config.option);
  const value = Option.getOrElse(configured, () => "");
  if (value === productionSocialCallbackOrigin) return;
  if (stage === productionStage)
    return yield* new DeploySettingRejected({
      message:
        `OAUTH_PROXY_PRODUCTION_URL is ${value === "" ? "unset" : `"${value}"`}; production needs ` +
        `"${productionSocialCallbackOrigin}", where its social sign-ins return. Apply ` +
        "apps/hosted/cloud/alchemy.github.ts, which sets the production GitHub variable, then " +
        "deploy again. Nothing was deployed.",
    });
  if (stage?.startsWith(testStagePrefix) === true && value !== "")
    return yield* new DeploySettingRejected({
      message:
        `OAUTH_PROXY_PRODUCTION_URL is "${value}"; a test stage's Google and GitHub sign-ins ` +
        `return through production at "${productionSocialCallbackOrigin}", and with any other ` +
        "address they end on production instead of the stage. Set it to that address, or deploy " +
        "with bun run hosted:cloud:test-stage, which sets it. Nothing was deployed.",
    });
});
