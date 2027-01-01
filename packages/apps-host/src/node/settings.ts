import { Effect, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { StorageError } from "@executor-js/sdk/core";
import type { Result, SettingDeclaration } from "../../../apps-next/src/contract.ts";
import { activeDescription } from "./accounts.ts";
import { makeSettingsCipher, randomBase64Url, sha256Hex } from "./settings-cipher.ts";

const storage = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.mapError(() => new StorageError()));

export const makeSettings = (options: {
  readonly sql: SqlClient.SqlClient;
  readonly encryptionKey: Redacted.Redacted<string>;
  readonly settingsUrl: (app: string) => Effect.Effect<string, StorageError>;
}) => {
  const { sql } = options;
  const cipher = makeSettingsCipher(options.encryptionKey);
  const resource = (app: string, name: string) => `setting:${app}:${name}`;

  const stored = (app: string) =>
    Effect.gen(function* () {
      const rows = yield* storage(
        sql`select name, value, kind from apps_host_settings where app = ${app}`,
      );
      const values = new Map<string, string>();
      const kinds = new Map<string, string>();
      for (const row of rows) {
        const name = String(row["name"]);
        const bytes = row["value"] as Uint8Array;
        values.set(name, yield* storage(cipher.decrypt(resource(app, name), bytes)));
        kinds.set(name, String(row["kind"]));
      }
      return Object.assign(values, { kinds });
    });

  const write = (
    app: string,
    name: string,
    value: string,
    by: string | null,
    kind: SettingDeclaration["kind"],
  ) =>
    Effect.gen(function* () {
      const encrypted = yield* storage(cipher.encrypt(resource(app, name), value));
      yield* storage(
        sql`insert into apps_host_settings (app, name, value, kind, updated_by, updated_at)
          values (${app}, ${name}, ${encrypted}, ${kind}, ${by}, now())
          on conflict (app, name) do update set value = excluded.value, kind = excluded.kind,
            updated_by = excluded.updated_by, updated_at = now()`,
      );
    });

  const declared = (app: string, also?: "removing") =>
    Effect.map(
      storage(activeDescription(sql, app, also)),
      (description) => description?.settings ?? [],
    );

  const generate = (
    app: string,
    settings: ReadonlyArray<SettingDeclaration>,
    have: Map<string, string>,
  ) =>
    Effect.forEach(
      settings.filter((setting) => setting.kind === "generated" && !have.has(setting.name)),
      (setting) =>
        Effect.gen(function* () {
          const value = yield* randomBase64Url(32);
          yield* write(app, setting.name, value, null, "generated");
          have.set(setting.name, value);
        }),
      { discard: true },
    );

  const read = (app: string) =>
    Effect.gen(function* () {
      const settings = yield* declared(app, "removing");
      const have = yield* stored(app);
      yield* generate(app, settings, have);
      const values: Record<string, string> = {};
      for (const setting of settings) {
        const value = have.get(setting.name) ?? setting.default ?? undefined;
        if (value !== undefined) values[setting.name] = value;
      }
      const version = (yield* sha256Hex(JSON.stringify(Object.entries(values).sort()))).slice(
        0,
        16,
      );
      const result: Result<{
        readonly values: Readonly<Record<string, string>>;
        readonly version: string;
        readonly url: string;
      }> = {
        ok: true,
        value: { values, version, url: yield* options.settingsUrl(app) },
      };
      return result;
    });

  const list = (app: string) =>
    Effect.gen(function* () {
      const settings = yield* declared(app);
      const have = yield* stored(app);
      yield* generate(app, settings, have);
      return settings.map((setting) => ({
        ...setting,
        set: have.has(setting.name),
        value:
          setting.kind === "text" && have.kinds.get(setting.name) === "text"
            ? (have.get(setting.name) ?? null)
            : null,
      }));
    });

  const set = (app: string, name: string, value: string, by: string | null) =>
    Effect.gen(function* () {
      const setting = (yield* declared(app)).find((entry) => entry.name === name);
      if (setting === undefined || setting.kind === "generated") return false;
      yield* write(app, name, value, by, setting.kind);
      return true;
    });

  const prepare = (app: string) =>
    Effect.gen(function* () {
      yield* generate(app, yield* declared(app), yield* stored(app));
    });

  return { read, list, set, prepare };
};

export type Settings = ReturnType<typeof makeSettings>;
