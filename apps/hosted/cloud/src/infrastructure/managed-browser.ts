import * as Cloudflare from "alchemy/Cloudflare";
import { Effect, Schema } from "effect";

export const browserUrlSetting = "EXECUTOR_BROWSER_URL";
export const browserSecretSetting = "EXECUTOR_BROWSER_SECRET";

const RunningBrowser = Schema.Struct({
  [browserUrlSetting]: Schema.NonEmptyString,
  [browserSecretSetting]: Schema.NonEmptyString,
});

const configuredBrowser = (environment: Record<string, unknown>) =>
  Schema.is(RunningBrowser)(environment)
    ? { url: environment[browserUrlSetting], secret: environment[browserSecretSetting] }
    : undefined;

export const browserSettings = Effect.gen(function* () {
  const worker = yield* Cloudflare.Worker;
  if (!globalThis.__ALCHEMY_RUNTIME__) {
    const { deployedBrowser } = yield* Effect.promise(() => import("./managed-browser-deploy.ts"));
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
