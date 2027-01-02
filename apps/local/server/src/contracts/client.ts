import { Config, Schema } from "effect";

export const BrowserSession = Schema.Struct({ authenticated: Schema.Boolean });
export const LocalConfigurationReason = Schema.Literals([
  "credential-unavailable",
  "credential-denied",
  "credential-missing",
  "invalid",
  "misconfigured",
  "locked",
  "older-data",
  "newer-data",
  "io",
  "windows-runtime-missing",
]);
export type LocalConfigurationReason = typeof LocalConfigurationReason.Type;

export class LocalConfigurationError extends Schema.TaggedError<LocalConfigurationError>()(
  "LocalConfigurationError",
  {
    reason: LocalConfigurationReason,
    message: Schema.String,
  },
) {}

export const KeyStorage = Schema.Literals(["os", "file"]);
export type KeyStorage = typeof KeyStorage.Type;
export const keyStorageConfig = Config.schema(KeyStorage, "EXECUTOR_KEY_STORAGE").pipe(
  Config.option,
);
export const keyStorageInvalid =
  'EXECUTOR_KEY_STORAGE must be "file" (keep keys in keys.json) or "os" (OS credential store only), or unset. Nothing was changed.';
