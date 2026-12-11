import { Config, Effect, Option, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { createHash } from "node:crypto";
import { DeploySettingRejected } from "./deploy-settings.ts";

export const appsSettingsKeySetting = "EXECUTOR_APPS_SETTINGS_KEY";

const keyPattern = /^[0-9a-f]{64}$/u;

const howToMake = `Generate one once with \`openssl rand -hex 32\` (64 lowercase hexadecimal characters, 32 random bytes), keep it in 1Password, and set it as the deploy secret ${appsSettingsKeySetting}.`;

export const appsSettingsKeyRefusal = (value: string | undefined): string | undefined =>
  value === undefined || value === ""
    ? `${appsSettingsKeySetting} is not set, and new-format apps seal every app setting with it. ${howToMake} Nothing was deployed.`
    : keyPattern.test(value)
      ? undefined
      : `${appsSettingsKeySetting} must be 64 lowercase hexadecimal characters (32 bytes), and this one is not. ${howToMake} Nothing was deployed.`;

export const appsSettingsKeyFingerprint = (key: string) =>
  createHash("sha256").update(`executor apps settings key\n${key}`).digest("hex");

export const appsSettingsKeyChangeRefusal = (
  stored: string | undefined,
  current: string,
  sealedSettings: number,
): string | undefined =>
  stored === undefined || stored === current || sealedSettings === 0
    ? undefined
    : `${appsSettingsKeySetting} is not the key this Executor's ${sealedSettings} stored app settings were sealed with, so they could not be read with it. Deploy with the key they were sealed with. Changing the key is not supported yet. The migration stopped this deploy, and nothing was changed.`;

export const appsSettingsKey = Effect.gen(function* () {
  const value = yield* Config.Redacted(appsSettingsKeySetting).pipe(
    Config.option,
    Effect.catchTag("ConfigError", () =>
      Effect.fail(
        new DeploySettingRejected({ message: `${appsSettingsKeySetting} could not be read.` }),
      ),
    ),
  );
  const raw = Option.match(value, { onNone: () => undefined, onSome: Redacted.value });
  const refusal = appsSettingsKeyRefusal(raw);
  if (refusal !== undefined || raw === undefined)
    return yield* new DeploySettingRejected({ message: refusal ?? "" });
  return Redacted.make(raw);
});

export const guardAppsSettingsKey = Effect.gen(function* () {
  const current = appsSettingsKeyFingerprint(Redacted.value(yield* appsSettingsKey));
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table if not exists cloud_apps_settings_key (
    one boolean primary key default true check (one),
    fingerprint text not null,
    recorded_at timestamp with time zone not null default now()
  )`;
  const [stored] = yield* sql<{
    readonly fingerprint: string;
  }>`select fingerprint from cloud_apps_settings_key`;
  const [counted] = yield* sql<{
    readonly settings: number | string;
  }>`select count(*) as settings from apps_host_settings`;
  const refusal = appsSettingsKeyChangeRefusal(
    stored?.fingerprint,
    current,
    Number(counted?.settings ?? 0),
  );
  if (refusal !== undefined) return yield* new DeploySettingRejected({ message: refusal });
  yield* sql`insert into cloud_apps_settings_key (one, fingerprint) values (true, ${current})
    on conflict (one) do update set fingerprint = excluded.fingerprint, recorded_at = now()
    where cloud_apps_settings_key.fingerprint <> excluded.fingerprint`;
});
