import {
  Config,
  ConfigProvider,
  Console,
  Effect,
  FileSystem,
  Option,
  Path,
  PlatformError,
  Redacted,
  Result,
  Schema,
} from "effect";
import { Hex } from "effect/encoding";
import { osStoreLocked } from "@executor-js/app-management/os-store";
import { lock } from "proper-lockfile";
import { config } from "../contracts/config.ts";
import { dataDirectoryConfig } from "../contracts/service.ts";
import {
  keyStorageConfig,
  keyStorageInvalid,
  type KeyStorage,
  LocalConfigurationError,
  type LocalConfigurationReason,
  LocalCredentialService,
  LocalInstallation as Installation,
} from "../contracts/auth.ts";
import { desktopPairing } from "../contracts/startup.ts";
import { writeAtomically } from "./atomic-file.ts";
import { readSettings } from "./service-files.ts";

const Keys = Schema.Struct({
  apiKey: Schema.RedactedFromValue(Schema.String.check(Schema.isMinLength(32))),
  encryptionKey: Schema.RedactedFromValue(
    Schema.String.check(Schema.isPattern(/^[a-fA-F0-9]{64}$/u)),
  ),
});
const detail = (error: unknown) =>
  error instanceof Error
    ? error.message
        .replace(/\p{Cc}+/gu, " ")
        .replace(/[0-9a-fA-F]{32,}/g, "[redacted]")
        .trim()
        .slice(0, 240)
    : "unknown error";
const optIn = "set EXECUTOR_KEY_STORAGE=file to keep this new directory's keys in keys.json";
const unavailable = (reason: string, firstStart: boolean) =>
  new LocalConfigurationError({
    reason: "credential-unavailable",
    message: firstStart
      ? `The OS credential store could not be found (${reason}), and EXECUTOR_KEY_STORAGE=os requires it. On Linux, start a Secret Service such as GNOME Keyring, or ${optIn}. No keys were created.`
      : `The OS credential store could not be found (${reason}), and this directory keeps its keys there. On Linux, start a Secret Service such as GNOME Keyring. No replacement keys were created.`,
  });
const unlock: Readonly<Record<string, string>> = {
  linux:
    "unlock the keyring, for GNOME Keyring with `systemd-ask-password | tr -d '\\n' | gnome-keyring-daemon --replace --unlock`",
  darwin: "unlock the keychain with `security unlock-keychain`",
};
const denied = (reason: string, platform: string, firstStart: boolean) =>
  new LocalConfigurationError({
    reason: "credential-denied",
    message: [
      `Access to the OS credential store was denied, or the store is locked (${reason}).`,
      "Start Executor again to be asked again, then allow access or unlock the store.",
      ...(unlock[platform] === undefined
        ? []
        : [`Where no prompt can appear, such as over SSH, first ${unlock[platform]}.`]),
      ...(firstStart ? [`Or ${optIn}.`] : []),
      "No keys were saved to a file.",
    ].join(" "),
  });
const waiting = (platform: string, firstStart: boolean, service: boolean) =>
  [
    "Executor is waiting for the OS credential store, which keeps its keys. Allow access or unlock the store in the window your system shows.",
    ...(unlock[platform] === undefined
      ? []
      : [
          `If you see no window, ${unlock[platform]}, then ${service ? "run `executor service restart`" : "stop Executor and start it again"}.`,
        ]),
    ...(firstStart
      ? [
          `To keep this new directory's keys in keys.json instead, ${service ? "run `executor service set env EXECUTOR_KEY_STORAGE file`, then start Executor again" : "stop Executor and start it with EXECUTOR_KEY_STORAGE=file"}.`,
        ]
      : []),
  ].join(" ");
const mismatch = (requested: KeyStorage, kept: KeyStorage) =>
  new LocalConfigurationError({
    reason: "misconfigured",
    message: `This directory keeps its keys in ${kept === "file" ? "keys.json" : "the OS credential store"}, so EXECUTOR_KEY_STORAGE=${requested} cannot apply. Executor never switches key storage or moves keys. Unset EXECUTOR_KEY_STORAGE, or use a new EXECUTOR_DATA_DIR. Nothing was changed.`,
  });

type StoreFailure = { readonly kind: "absent" | "denied"; readonly reason: string };
const absent = (error: unknown): StoreFailure => ({ kind: "absent", reason: detail(error) });
const classify =
  (platform: string) =>
  (error: unknown): StoreFailure => ({
    kind:
      platform === "win32" &&
      error instanceof Error &&
      error.message.includes("ERROR_NO_SUCH_LOGON_SESSION")
        ? "absent"
        : "denied",
    reason: detail(error),
  });
const invalid = () =>
  new LocalConfigurationError({
    reason: "invalid",
    message:
      "Executor's saved key or installation record is invalid. Restore the original OS credential or key file and installation.json from your backup. Keys have not been replaced.",
  });

const keyFileUnusable = (
  keyFile: string,
  error: PlatformError.PlatformError | Schema.SchemaError,
) =>
  new LocalConfigurationError({
    reason:
      error._tag === "SchemaError"
        ? "invalid"
        : error.reason._tag === "NotFound"
          ? "credential-missing"
          : "io",
    message: `Executor's key file ${keyFile} is missing or invalid. Restore it from your backup. Keys have not been replaced.`,
  });

const randomKey = () => Redacted.make(Hex.encode(crypto.getRandomValues(new Uint8Array(32))));

const keyFileNotice = (keyFile: string, chosen: boolean) =>
  `${chosen ? "EXECUTOR_KEY_STORAGE=file" : "OS credential store not found"}; keys saved to ${keyFile}`;

const lockDirectory = (directory: string, message: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    return yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: () =>
          lock(directory, { retries: 0, lockfilePath: path.join(directory, ".bootstrap.lock") }),
        catch: () => new LocalConfigurationError({ reason: "locked", message }),
      }),
      (unlock) => Effect.promise(() => unlock()),
    );
  });

const credentialEntry = (id: string) =>
  Effect.gen(function* () {
    const { AsyncEntry } = yield* Effect.tryPromise({
      try: () => import("@napi-rs/keyring"),
      catch: absent,
    });
    return yield* Effect.try({
      try: () =>
        new AsyncEntry(LocalCredentialService, id, {
          linux: { store: "secret-service" },
        }),
      catch: absent,
    });
  });

const decodeKeys = Schema.decodeUnknownEffect(Schema.fromJsonString(Keys));
const encodeKeys = Schema.encodeEffect(Schema.fromJsonString(Keys));

const dataDirectory = Effect.gen(function* () {
  const path = yield* Path.Path;
  const directory = path.resolve(yield* dataDirectoryConfig);
  return {
    directory,
    marker: path.join(directory, "installation.json"),
    keyFile: path.join(directory, "keys.json"),
    explicitApi: yield* Config.Redacted("EXECUTOR_API_KEY").pipe(Config.option),
    explicitEncryption: yield* Config.Redacted("EXECUTOR_ENCRYPTION_KEY").pipe(Config.option),
  };
});

const decodeInstallation = (marker: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs
      .readFileString(marker)
      .pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Installation))),
        Effect.mapError(invalid),
      );
  });

const readInstallation = (marker: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return (yield* fs.exists(marker))
      ? Option.some(yield* decodeInstallation(marker))
      : Option.none<typeof Installation.Type>();
  });

const readKeyFile = (keyFile: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.readFileString(keyFile).pipe(Effect.flatMap(decodeKeys));
  }).pipe(Effect.mapError((error) => keyFileUnusable(keyFile, error)));

interface WaitNotice {
  readonly service: boolean;
  readonly report: (message: string) => Effect.Effect<void>;
}
const ownNotice: WaitNotice = { service: false, report: Console.error };
interface StoreWait extends WaitNotice {
  readonly platform: string;
  readonly firstStart: boolean;
}
const reportingWait =
  ({ platform, firstStart, service, report }: StoreWait) =>
  <A, E, R>(call: Effect.Effect<A, E, R>) =>
    Effect.scoped(
      Effect.sleep("3 seconds").pipe(
        Effect.andThen(report(waiting(platform, firstStart, service))),
        Effect.forkScoped,
        Effect.andThen(call),
      ),
    );

const readCredential = (id: string, wait: StoreWait) =>
  Effect.gen(function* () {
    if (yield* osStoreLocked)
      return yield* Effect.fail<StoreFailure>({
        kind: "denied",
        reason: "the default keyring is locked, and no unlock window can open here",
      });
    const entry = yield* credentialEntry(id);
    const stored = yield* Effect.tryPromise({
      try: (signal) => entry.getPassword(signal),
      catch: classify(wait.platform),
    });
    return { entry, stored: stored ?? undefined };
  }).pipe(reportingWait(wait));

const credentialMissing = () =>
  new LocalConfigurationError({
    reason: "credential-missing",
    message:
      "Executor's OS credential is missing for an existing installation. Restore that credential from your backup. It has not been replaced.",
  });

const storedKeys = (stored: string | undefined) =>
  stored === undefined
    ? Effect.fail(credentialMissing())
    : decodeKeys(stored).pipe(Effect.mapError(invalid));

const refusedAgain = (reason: string) =>
  `Access to the OS credential store was denied, or the store is locked (${reason}). Allow access or unlock the store, then try again.`;

const configure = (directory: string, keys: typeof Keys.Type) =>
  Effect.gen(function* () {
    const base = yield* ConfigProvider.ConfigProvider;
    return yield* config.pipe(
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromUnknown({
          EXECUTOR_DATA_DIR: directory,
          EXECUTOR_API_KEY: Redacted.value(keys.apiKey),
          EXECUTOR_ENCRYPTION_KEY: Redacted.value(keys.encryptionKey),
        }).pipe(ConfigProvider.orElse(base)),
      ),
    );
  });

export const keyStorageSetting = keyStorageConfig.pipe(
  Effect.mapError(
    () => new LocalConfigurationError({ reason: "misconfigured", message: keyStorageInvalid }),
  ),
);

export const localConfiguration = (platform: string, notice: WaitNotice = ownNotice) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const keyStorage = yield* keyStorageSetting;
      const { directory, marker, keyFile, explicitApi, explicitEncryption } = yield* dataDirectory;

      yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
      yield* lockDirectory(
        directory,
        "Executor could not lock its data directory. Start one instance per directory.",
      );

      const databases = yield* Effect.forEach(
        ["executor.pglite", "browser-auth.pglite", "mcp-auth.pglite"],
        (name) => fs.exists(path.join(directory, name)),
      );
      const existing = databases.some(Boolean);
      const saved = yield* readInstallation(marker);
      const savedMarker = Option.isSome(saved);
      const explicit = Option.isSome(explicitApi) || Option.isSome(explicitEncryption);
      if (!explicit && !savedMarker && existing)
        return yield* new LocalConfigurationError({
          reason: "credential-missing",
          message:
            "Existing Executor data has no installation record. Supply its original EXECUTOR_API_KEY and EXECUTOR_ENCRYPTION_KEY, or restore installation.json and its matching OS credential or key file. No new keys were created.",
        });
      const installation = Option.getOrElse(saved, () =>
        Installation.make({
          version: 1,
          id: crypto.randomUUID(),
          state: explicit ? "external" : "pending",
        }),
      );

      const writeFile = (destination: string, contents: string) =>
        writeAtomically(platform, directory, destination, contents);
      const writeMarker = (state: typeof Installation.Type.state) =>
        writeFile(marker, JSON.stringify({ ...installation, state }));
      if (explicit) {
        if (Option.isSome(keyStorage))
          return yield* new LocalConfigurationError({
            reason: "misconfigured",
            message:
              "Supplied EXECUTOR_API_KEY and EXECUTOR_ENCRYPTION_KEY are never stored, so EXECUTOR_KEY_STORAGE cannot apply. Unset one or the other.",
          });
        if (Option.isNone(explicitApi) || Option.isNone(explicitEncryption))
          return yield* new LocalConfigurationError({
            reason: "misconfigured",
            message:
              "Supply both EXECUTOR_API_KEY and EXECUTOR_ENCRYPTION_KEY, or leave both unset to use the OS credential store.",
          });
        if (installation.state !== "external")
          return yield* new LocalConfigurationError({
            reason: "misconfigured",
            message: `This directory uses ${installation.state === "file" ? "its key file" : "the OS credential store"}. Unset EXECUTOR_API_KEY and EXECUTOR_ENCRYPTION_KEY to use its saved keys. Changing key storage requires an explicit transfer.`,
          });
        const settings = yield* config;
        if (!savedMarker) yield* writeMarker("external");
        return settings;
      }
      if (installation.state === "external")
        return yield* new LocalConfigurationError({
          reason: "credential-missing",
          message:
            "This directory uses supplied keys. Set its original EXECUTOR_API_KEY and EXECUTOR_ENCRYPTION_KEY. No replacement keys were created.",
        });
      const firstStart = installation.state === "pending" && !existing;
      const interrupted = firstStart && (yield* fs.exists(keyFile));
      const kept: KeyStorage | undefined =
        installation.state === "file" || interrupted ? "file" : firstStart ? undefined : "os";
      if (Option.isSome(keyStorage) && kept !== undefined && keyStorage.value !== kept)
        return yield* mismatch(keyStorage.value, kept);
      if (installation.state === "file")
        return yield* configure(directory, yield* readKeyFile(keyFile));
      if (!savedMarker) yield* writeMarker("pending");
      if (interrupted) {
        const keys = yield* readKeyFile(keyFile);
        yield* writeMarker("file");
        return yield* configure(directory, keys);
      }

      const generated = () => Keys.make({ apiKey: randomKey(), encryptionKey: randomKey() });
      const saveKeyFile = (chosen: boolean) =>
        Effect.gen(function* () {
          const keys = generated();
          yield* writeFile(keyFile, yield* encodeKeys(keys));
          yield* writeMarker("file");
          yield* Console.error(keyFileNotice(keyFile, chosen));
          return yield* configure(directory, keys);
        });
      if (Option.contains(keyStorage, "file")) return yield* saveKeyFile(true);
      const storeFailed = (failure: StoreFailure) =>
        failure.kind === "denied"
          ? Effect.fail(denied(failure.reason, platform, firstStart))
          : firstStart && Option.isNone(keyStorage)
            ? saveKeyFile(false)
            : Effect.fail(unavailable(failure.reason, firstStart));

      const wait = { platform, firstStart, ...notice };
      const store = yield* readCredential(installation.id, wait).pipe(Effect.result);
      if (Result.isFailure(store)) return yield* storeFailed(store.failure);
      const { entry, stored } = store.success;
      if (stored !== undefined) {
        const keys = yield* storedKeys(stored);
        if (installation.state === "pending") yield* writeMarker("ready");
        return yield* configure(directory, keys);
      }
      if (!firstStart) return yield* credentialMissing();
      const keys = generated();
      const encoded = yield* encodeKeys(keys);
      const written = yield* Effect.tryPromise({
        try: (signal) => entry.setPassword(encoded, signal),
        catch: classify(platform),
      }).pipe(reportingWait(wait), Effect.result);
      if (Result.isFailure(written)) return yield* storeFailed(written.failure);
      yield* writeMarker("ready");
      return yield* configure(directory, keys);
    }),
  ).pipe(
    Effect.catchTag("PlatformError", () =>
      Effect.fail(
        new LocalConfigurationError({
          reason: "io",
          message:
            "Executor could not read or write its installation record. Check the data directory permissions and available disk space. Existing keys have not been replaced.",
        }),
      ),
    ),
  );

export const withKeyFileNotice = <A, E, R>(directory: string, start: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const recorded = readInstallation(path.join(directory, "installation.json")).pipe(
      Effect.map(Option.map(({ state }) => state)),
      Effect.orElseSucceed(() => Option.none()),
    );
    const before = yield* recorded;
    const result = yield* start;
    if (Option.isNone(before) && Option.contains(yield* recorded, "file")) {
      const env = yield* readSettings(directory).pipe(
        Effect.map((settings) => settings.env ?? {}),
        Effect.orElseSucceed(() => ({})),
      );
      const base = yield* ConfigProvider.ConfigProvider;
      const storage = yield* keyStorageConfig.pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown(env).pipe(ConfigProvider.orElse(base)),
        ),
        Effect.orElseSucceed(() => Option.none()),
      );
      yield* Console.error(
        keyFileNotice(path.join(directory, "keys.json"), Option.contains(storage, "file")),
      );
    }
    return result;
  });

export const savedApiKey = (platform: string) =>
  Effect.gen(function* () {
    const { directory, marker, keyFile, explicitApi } = yield* dataDirectory;
    if (Option.isSome(explicitApi))
      return { directory, apiKey: explicitApi.value, keys: "supplied" as const };
    const installation = yield* readInstallation(marker);
    if (Option.isNone(installation) || installation.value.state === "pending")
      return yield* new LocalConfigurationError({
        reason: "credential-missing",
        message: `${directory} has no saved keys. Start Executor with this data directory first, or set EXECUTOR_DATA_DIR to the folder the running server uses. ${desktopPairing} No keys were created.`,
      });
    const { id, state } = installation.value;
    if (state === "external")
      return yield* new LocalConfigurationError({
        reason: "credential-missing",
        message: `${directory} uses supplied keys, which Executor never saves. Set EXECUTOR_API_KEY to the key its server started with. No keys were created.`,
      });
    const keys =
      state === "file"
        ? yield* readKeyFile(keyFile)
        : yield* readCredential(id, { platform, firstStart: false, ...ownNotice }).pipe(
            Effect.mapError((failure) =>
              failure.kind === "denied"
                ? new LocalConfigurationError({
                    reason: "credential-denied",
                    message: `${refusedAgain(failure.reason)} Nothing was changed.`,
                  })
                : unavailable(failure.reason, false),
            ),
            Effect.flatMap(({ stored }) => storedKeys(stored)),
          );
    return { directory, apiKey: keys.apiKey, keys: "saved" as const };
  }).pipe(
    Effect.catchTag("PlatformError", () =>
      Effect.fail(
        new LocalConfigurationError({
          reason: "io",
          message:
            "Executor could not read its installation record or key file. Check the data directory permissions. Nothing was changed.",
        }),
      ),
    ),
  );

const unchanged = (reason: LocalConfigurationReason, message: string) =>
  new LocalConfigurationError({ reason, message: `${message} The API key was not changed.` });

export const rotateApiKey = (platform: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { directory, marker, keyFile, explicitApi, explicitEncryption } = yield* dataDirectory;
      if (Option.isSome(explicitApi) || Option.isSome(explicitEncryption))
        return yield* unchanged(
          "misconfigured",
          "Supplied EXECUTOR_API_KEY and EXECUTOR_ENCRYPTION_KEY are never stored. Change EXECUTOR_API_KEY where you set it.",
        );
      const fs = yield* FileSystem.FileSystem;
      if (!(yield* fs.exists(marker)))
        return yield* unchanged(
          "credential-missing",
          "This directory has no saved keys. Start Executor once to create them.",
        );
      yield* lockDirectory(
        directory,
        "Executor is starting with this data directory. Try again once it has started. The API key was not changed.",
      );
      const installation = yield* decodeInstallation(marker);
      const rotated = (keys: typeof Keys.Type) =>
        Keys.make({ apiKey: randomKey(), encryptionKey: keys.encryptionKey });
      switch (installation.state) {
        case "external":
          return yield* unchanged(
            "misconfigured",
            "This directory uses supplied keys, which Executor never stores. Change EXECUTOR_API_KEY where you set it.",
          );
        case "pending":
          return yield* unchanged(
            "credential-missing",
            "This directory has not finished its first start. Start Executor once to create its keys.",
          );
        case "file": {
          const keys = yield* readKeyFile(keyFile);
          yield* writeAtomically(platform, directory, keyFile, yield* encodeKeys(rotated(keys)));
          return;
        }
        case "ready": {
          const storeFailed = (failure: StoreFailure) =>
            failure.kind === "denied"
              ? unchanged("credential-denied", refusedAgain(failure.reason))
              : unavailable(failure.reason, false);
          const wait = { platform, firstStart: false, ...ownNotice };
          const { entry, stored } = yield* readCredential(installation.id, wait).pipe(
            Effect.mapError(storeFailed),
          );
          const encoded = yield* encodeKeys(rotated(yield* storedKeys(stored)));
          yield* Effect.tryPromise({
            try: (signal) => entry.setPassword(encoded, signal),
            catch: classify(platform),
          }).pipe(reportingWait(wait), Effect.mapError(storeFailed));
          return;
        }
      }
    }),
  ).pipe(
    Effect.catchTag("PlatformError", () =>
      Effect.fail(
        unchanged(
          "io",
          "Executor could not read or write its installation record or key file. Check the data directory permissions and available disk space.",
        ),
      ),
    ),
  );
