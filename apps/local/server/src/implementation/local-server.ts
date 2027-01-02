import { loadModule, LocalServerUnavailable } from "@executor-js/app-management/load-module";
import { Config, Effect, Option, Schema } from "effect";
import { LocalConfigurationError } from "../contracts/client.ts";
import { ServiceFailed, ServiceSettingInvalid } from "../contracts/service.ts";
import { PairFailed, UpgradeFailed } from "../contracts/startup.ts";

export const explained = Schema.is(
  Schema.Union([
    LocalConfigurationError,
    PairFailed,
    UpgradeFailed,
    ServiceFailed,
    ServiceSettingInvalid,
  ]),
);

export const localServer = Effect.gen(function* () {
  const supplied = yield* Config.Redacted("EXECUTOR_API_KEY").pipe(Config.option);
  const [{ ensure, standalone }, { readSettings, serviceDirectory }] = yield* loadModule(
    "the local server client",
    () => Promise.all([import("./service-client.ts"), import("./service-files.ts")]),
  );
  const directory = yield* serviceDirectory;
  const service =
    (yield* readSettings(directory)).disabled === true
      ? yield* standalone
      : yield* ensure(directory, { version: "ignore" });
  return { url: service.url, token: Option.getOrElse(supplied, () => service.password) };
}).pipe(
  Effect.mapError((error) =>
    explained(error) ? new LocalServerUnavailable({ message: error.message }) : error,
  ),
);
