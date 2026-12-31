import { CredentialsError, type CredentialSourceUnavailable } from "@executor-js/sdk/core";
import { Config, Effect, FileSystem, Option, Path, Redacted, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { onePasswordLimits } from "../contracts/one-password.ts";

export type OnePasswordAuth =
  | { readonly kind: "account"; readonly account: string }
  | { readonly kind: "service"; readonly token: Redacted.Redacted<string> };

type Reason = CredentialSourceUnavailable["reason"];

const texts: Readonly<
  Record<
    Exclude<Reason, "unsupported"> | "removed" | "unasked" | "unreadable",
    readonly [string, string]
  >
> = {
  locked: ["1Password is locked.", "Unlock 1Password, then try again."],
  declined: [
    "1Password asked for permission, and it was not given.",
    "Try again and approve 1Password's request.",
  ],
  timed_out: [
    "1Password did not answer in time. It may be waiting for your approval.",
    "Open and unlock 1Password, approve its request, then try again.",
  ],
  not_installed: [
    "The 1Password command line (op) was not found on this computer.",
    "Install it from https://www.1password.dev/cli/get-started, then try again.",
  ],
  outdated: [
    "The 1Password command line (op) on this computer is too old.",
    "Update it to version 2.18 or later, then try again.",
  ],
  not_connected: [
    "The 1Password command line is not connected to this 1Password account.",
    "In the 1Password app, open Settings, Developer and turn on the 1Password CLI integration, then try again.",
  ],
  not_found: [
    "The item or field this account points to is no longer in 1Password, or this sign-in cannot see it.",
    "Restore it in 1Password, or choose another item under Update credentials.",
  ],
  refused: [
    "1Password does not accept this service account's token.",
    "Add the service account again with a current token.",
  ],
  removed: [
    "The 1Password service account that read this account's key was removed from Executor.",
    "Choose the item again under Update credentials.",
  ],
  rate_limited: [
    "This 1Password service account has reached its request limit.",
    "Wait until 1Password allows requests again, then try again.",
  ],
  unasked: [
    "Executor needs a key from 1Password to show this, and opening a page never asks for it.",
    "Use one of the app's tools or check the account's health, then open this page again.",
  ],
  unreadable: [
    "Executor could not read the 1Password service accounts saved on this computer.",
    "Restart Executor and try again. If it stays like this, paste the key under Update credentials.",
  ],
  failed: [
    "1Password could not read the item this account points to.",
    "Check that 1Password works on this computer, then try again.",
  ],
};

export const unavailable = (reason: keyof typeof texts) =>
  new CredentialsError({
    unavailable: {
      source: "1Password",
      reason:
        reason === "removed"
          ? "refused"
          : reason === "unasked" || reason === "unreadable"
            ? "failed"
            : reason,
      problem: texts[reason][0],
      action: texts[reason][1],
    },
  });

export const concernsSignIn = (error: CredentialsError) =>
  error.unavailable !== undefined &&
  ["locked", "declined", "timed_out", "not_connected", "refused", "rate_limited"].includes(
    error.unavailable.reason,
  );

// external: `op` names vaults, items and accounts in its errors, so its text is only compared with these.
const known: ReadonlyArray<readonly [RegExp, keyof typeof texts]> = [
  [/app is locked/iu, "locked"],
  [/prompt dismissed|authorization denied/iu, "declined"],
  [/authorization timeout|desktop app timed out/iu, "timed_out"],
  [/unknown (?:flag|command|shorthand flag)/iu, "outdated"],
  [/rate limit|too many requests|\b429\b/iu, "rate_limited"],
  [/DecodeSACredentials|service[_ ]account[_ ]deleted|service account token/iu, "refused"],
  [
    /isn't (?:an item|a vault|a field)|does not have a field|couldn't be found|could not find|more than one item/iu,
    "not_found",
  ],
  [
    /no accounts configured|connecting to desktop app|not (?:currently )?signed in|found no accounts?|session expired/iu,
    "not_connected",
  ],
];

const reasonOf = (printed: string, auth: OnePasswordAuth | undefined) => {
  const found = known.find(([text]) => text.test(printed))?.[1];
  if (auth?.kind === "service") {
    if (found === "not_connected") return "refused";
    if (found === undefined && /\b(?:401|403)\b|unauthorized|forbidden/iu.test(printed))
      return "refused";
  }
  return found ?? "failed";
};

const newEnough = (version: string) => {
  const match = /^(\d+)\.(\d+)/u.exec(version.trim());
  if (match === null) return false;
  const major = Number(match[1]);
  return major > 2 || (major === 2 && Number(match[2]) >= 18);
};

// external: `op` takes its account, token or Connect server from the environment it is started in.
const keptOpSettings = new Set(["OP_CONFIG_DIR", "OP_BIOMETRIC_UNLOCK_ENABLED"]);
const environmentOf = (
  auth: OnePasswordAuth | undefined,
): Record<string, string | Redacted.Redacted<string> | undefined> => ({
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^EXECUTOR_/iu.test(name) && (!/^OP_/iu.test(name) || keptOpSettings.has(name)),
    ),
  ),
  OP_INJECT_NO_WARNING: "true",
  ...(auth?.kind === "service" ? { OP_SERVICE_ACCOUNT_TOKEN: auth.token } : {}),
});

const usualFolders: Readonly<Record<string, ReadonlyArray<string>>> = {
  darwin: ["/opt/homebrew/bin", "/usr/local/bin"],
  linux: ["/usr/local/bin", "/usr/bin"],
};

// external: apps started from the desktop often lack the folders a terminal finds `op` in.
const find = (chosen: Option.Option<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const isFile = (file: string) =>
      fs.stat(file).pipe(
        Effect.map((info) => info.type === "File"),
        Effect.orElseSucceed(() => false),
      );
    if (Option.isSome(chosen)) return (yield* isFile(chosen.value)) ? chosen.value : undefined;
    const windows = process.platform === "win32";
    const local = process.env["LOCALAPPDATA"];
    const folders = [
      ...(process.env["PATH"] ?? "").split(windows ? ";" : ":").filter(path.isAbsolute),
      ...(windows && local !== undefined
        ? [path.join(local, "Microsoft", "WinGet", "Links")]
        : (usualFolders[process.platform] ?? [])),
    ];
    for (const folder of folders) {
      const file = path.join(folder, windows ? "op.exe" : "op");
      if (yield* isFile(file)) return file;
    }
    return undefined;
  });

export const onePasswordCommand = Effect.gen(function* () {
  const services = yield* Effect.context<
    FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
  >();
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const chosen = yield* Config.NonEmptyString("EXECUTOR_OP_PATH").pipe(
    Config.option,
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  const checked = new Set<string>();

  const spawn = (
    file: string,
    args: ReadonlyArray<string>,
    auth: OnePasswordAuth | undefined,
    input: string | undefined,
  ) =>
    Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(
          ChildProcess.make(file, args, {
            env: environmentOf(auth),
            extendEnv: false,
            // external: 1Password recognises who it approved by the session a command runs in, so a command in a session of its own asks every time.
            detached: false,
            stdin: input === undefined ? "ignore" : Stream.succeed(new TextEncoder().encode(input)),
            stdout: "pipe",
            stderr: "pipe",
            forceKillAfter: "2 seconds",
          }),
        );
        const text = <E>(stream: Stream.Stream<Uint8Array, E>) =>
          stream.pipe(Stream.decodeText(), Stream.mkString);
        const [code, output, printed] = yield* Effect.all(
          [child.exitCode, text(child.stdout), text(child.stderr)],
          { concurrency: "unbounded" },
        );
        return { code: Number(code), output: Redacted.make(output), printed };
      }),
    ).pipe(
      Effect.mapError(() => unavailable("not_installed")),
      Effect.timeoutOrElse({
        duration: onePasswordLimits.answerTime,
        orElse: () => Effect.fail(unavailable("timed_out")),
      }),
    );

  const located = find(chosen).pipe(Effect.provideContext(services));

  const run = (
    name: string,
    args: ReadonlyArray<string>,
    auth?: OnePasswordAuth,
    input?: string,
  ): Effect.Effect<Redacted.Redacted<string>, CredentialsError> =>
    Effect.gen(function* () {
      const file = yield* located;
      if (file === undefined) return yield* unavailable("not_installed");
      if (!checked.has(file)) {
        const version = yield* spawn(file, ["--version"], undefined, undefined);
        if (version.code !== 0 || !newEnough(Redacted.value(version.output)))
          return yield* unavailable("outdated");
        checked.add(file);
      }
      const { code, output, printed } = yield* spawn(
        file,
        auth?.kind === "account" ? [...args, `--account=${auth.account}`] : args,
        auth,
        input,
      );
      if (code !== 0) return yield* unavailable(reasonOf(printed, auth));
      return output;
    }).pipe(
      Effect.tapError((error) =>
        Effect.annotateCurrentSpan("onepassword.failure", error.unavailable?.reason ?? "failed"),
      ),
      Effect.withSpan("onepassword.command", {
        attributes: { "onepassword.command": name, "onepassword.sign_in": auth?.kind ?? "none" },
      }),
    );

  const json = <A, I>(schema: Schema.Codec<A, I>) => {
    const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(schema));
    return (name: string, args: ReadonlyArray<string>, auth?: OnePasswordAuth) =>
      run(name, [...args, "--format=json"], auth).pipe(
        Effect.flatMap((output) => decode(Redacted.value(output))),
        Effect.catchTag("SchemaError", () => Effect.fail(unavailable("failed"))),
      );
  };

  return { installed: Effect.map(located, (file) => file !== undefined), run, json };
});
export type OnePasswordCommand = Effect.Success<typeof onePasswordCommand>;
