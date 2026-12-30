import { createHash } from "node:crypto";
import {
  Clock,
  Config,
  Console,
  Duration,
  Effect,
  FileSystem,
  Option,
  Path,
  Redacted,
  Schema,
  Semaphore,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { FetchHttpClient } from "effect/http";
import { objectKey, storePrefixes } from "../contracts/product-store.ts";
import { remoteClient } from "./store-remote.ts";
import { sharedProductStore } from "../contracts/product-store.ts";

export class MacFailed extends Schema.TaggedError<MacFailed>()("MacFailed", {
  reason: Schema.String,
}) {
  override get message() {
    return this.reason;
  }
}

const security = "/usr/bin/security";
const notaryProfile = "executor-release";
const fail = (reason: string) => Effect.fail(new MacFailed({ reason }));

const randomHex = (bytes: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

const pemStream = (pem: Redacted.Redacted<string>) =>
  Stream.make(new TextEncoder().encode(`${Redacted.value(pem).trimEnd()}\n`));

const output = (command: string, args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
      const child = yield* processes.spawn(
        ChildProcess.make(command, args, { stdin: "ignore", stdout: "pipe", stderr: "pipe" }),
      );
      const [text, code] = yield* Effect.all(
        [child.all.pipe(Stream.decodeText(), Stream.mkString), child.exitCode],
        { concurrency: "unbounded" },
      );
      return { text, code: Number(code) };
    }),
  ).pipe(Effect.mapError((error) => new MacFailed({ reason: `${command}: ${error.message}` })));

const succeed = (command: string, args: ReadonlyArray<string>, describe: string) =>
  output(command, args).pipe(
    Effect.flatMap(({ text, code }) =>
      code === 0
        ? Effect.succeed(text)
        : fail(`${describe} failed (${command} exited ${code}): ${text.trim().slice(-600)}`),
    ),
  );

export const appleCredentialsPresent = Effect.gen(function* () {
  const names = [
    "EXECUTOR_MAC_SIGNING_KEY",
    "EXECUTOR_MAC_SIGNING_CERTIFICATE",
    "EXECUTOR_MAC_NOTARY_KEY",
    "EXECUTOR_MAC_NOTARY_KEY_ID",
    "EXECUTOR_MAC_NOTARY_ISSUER",
  ];
  const present = yield* Effect.forEach(names, (name) =>
    Config.String(name).pipe(
      Config.option,
      Effect.map((value) => Option.isSome(value) && value.value.trim() !== ""),
      Effect.orElseSucceed(() => false),
    ),
  );
  return present.every(Boolean);
});

const memoryVolume = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const name = `executor-signing-${randomHex(8)}`;
  const device = yield* Effect.acquireRelease(
    succeed(
      "/usr/bin/hdiutil",
      ["attach", "-nomount", "ram://2048"],
      "Making a memory volume",
    ).pipe(Effect.map((text) => text.trim().split(/\s+/u)[0] ?? "")),
    (device) =>
      succeed("/usr/sbin/diskutil", ["eject", device], "Ejecting the memory volume").pipe(
        Effect.ignore,
      ),
  );
  if (!/^\/dev\/disk\d+$/u.test(device)) return yield* fail("hdiutil returned no device");
  yield* succeed("/usr/sbin/diskutil", ["eraseVolume", "HFS+", name, device], "Formatting it");
  const directory = `/Volumes/${name}`;
  yield* fs.chmod(directory, 0o700);
  return directory;
});

const searchListLock = Semaphore.makeUnsafe(1);

const searchList = (change: (current: ReadonlyArray<string>) => ReadonlyArray<string>) =>
  searchListLock.withPermits(1)(
    Effect.gen(function* () {
      const current = (yield* succeed(
        security,
        ["list-keychains", "-d", "user"],
        "Listing keychains",
      ))
        .split("\n")
        .map((line) => line.trim().replace(/^"|"$/gu, ""))
        .filter((line) => line !== "");
      yield* succeed(
        security,
        ["list-keychains", "-d", "user", "-s", ...change(current)],
        "Setting the keychain search list",
      );
    }),
  );

export interface SigningSession {
  readonly identity: string;
  readonly keychain: string;
}

export const signingSession = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
  if (process.platform !== "darwin") return yield* fail("Signing needs macOS");
  if (!(yield* appleCredentialsPresent))
    return yield* fail(
      "The Apple signing and notary credentials are not in this environment (EXECUTOR_MAC_SIGNING_KEY, EXECUTOR_MAC_SIGNING_CERTIFICATE, EXECUTOR_MAC_NOTARY_KEY, EXECUTOR_MAC_NOTARY_KEY_ID, EXECUTOR_MAC_NOTARY_ISSUER)",
    );
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "executor-keychain-" });
  yield* fs.chmod(directory, 0o700);
  const keychain = path.join(directory, "release.keychain-db");
  const password = randomHex(24);
  yield* Effect.acquireRelease(
    succeed(security, ["create-keychain", "-p", password, keychain], "Creating a keychain"),
    () =>
      succeed(security, ["delete-keychain", keychain], "Deleting the keychain").pipe(Effect.ignore),
  );
  yield* succeed(security, ["set-keychain-settings", keychain], "Configuring the keychain");
  yield* succeed(security, ["unlock-keychain", "-p", password, keychain], "Unlocking it");
  yield* Effect.acquireRelease(
    searchList((current) => [keychain, ...current]),
    () =>
      searchList((current) => current.filter((entry) => entry !== keychain)).pipe(Effect.ignore),
  );
  const key = yield* Config.Redacted("EXECUTOR_MAC_SIGNING_KEY");
  const certificate = yield* Config.Redacted("EXECUTOR_MAC_SIGNING_CERTIFICATE");
  const transfer = randomHex(24);
  yield* Effect.scoped(
    Effect.gen(function* () {
      const archive = path.join(yield* memoryVolume, "identity.p12");
      const exported = yield* processes.exitCode(
        ChildProcess.make(
          "/usr/bin/openssl",
          [
            "pkcs12",
            "-export",
            "-inkey",
            "/dev/fd/3",
            "-in",
            "/dev/fd/4",
            "-passout",
            "env:EXECUTOR_MAC_PKCS12_PASSWORD",
            "-name",
            "executor-developer-id",
            "-out",
            archive,
          ],
          {
            env: { EXECUTOR_MAC_PKCS12_PASSWORD: transfer },
            extendEnv: true,
            stdin: "ignore",
            stdout: "ignore",
            stderr: "inherit",
            additionalFds: {
              fd3: { type: "input", stream: pemStream(key) },
              fd4: { type: "input", stream: pemStream(certificate) },
            },
          },
        ),
      );
      if (exported !== 0)
        return yield* fail(`Reading the signing key failed (openssl ${exported})`);
      yield* succeed(
        security,
        [
          "import",
          archive,
          "-k",
          keychain,
          "-f",
          "pkcs12",
          "-P",
          transfer,
          "-T",
          "/usr/bin/codesign",
        ],
        "Importing the identity",
      );
      const notary = path.join(path.dirname(archive), "key.p8");
      yield* fs.writeFileString(
        notary,
        `${Redacted.value(yield* Config.Redacted("EXECUTOR_MAC_NOTARY_KEY")).trimEnd()}\n`,
        { mode: 0o600 },
      );
      yield* succeed(
        "/usr/bin/xcrun",
        [
          "notarytool",
          "store-credentials",
          notaryProfile,
          "--key",
          notary,
          "--key-id",
          yield* Config.String("EXECUTOR_MAC_NOTARY_KEY_ID"),
          "--issuer",
          yield* Config.String("EXECUTOR_MAC_NOTARY_ISSUER"),
          "--keychain",
          keychain,
        ],
        "Storing the notary credentials",
      );
    }),
  );
  yield* succeed(
    security,
    [
      "set-key-partition-list",
      "-S",
      "apple-tool:,apple:,codesign:",
      "-s",
      "-k",
      password,
      keychain,
    ],
    "Allowing codesign to use the identity",
  );
  const listed = yield* succeed(
    security,
    ["find-identity", "-v", "-p", "codesigning", keychain],
    "Finding the identity",
  );
  const hashes = [...listed.matchAll(/^\s*\d+\)\s+([0-9A-F]{40})\s/gmu)].map(
    (match) => match[1] ?? "",
  );
  const [identity, ...extra] = hashes;
  if (identity === undefined || extra.length > 0)
    return yield* fail(`Expected one signing identity in the keychain, found ${hashes.length}`);
  return { identity, keychain } satisfies SigningSession;
}).pipe(
  Effect.mapError((error) =>
    error instanceof MacFailed ? error : new MacFailed({ reason: String(error) }),
  ),
);

const machOMagic = new Set([
  "feedface",
  "feedfacf",
  "cefaedfe",
  "cffaedfe",
  "cafebabe",
  "bebafeca",
]);

export const machOFiles = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const found: Array<{ readonly file: string; readonly executable: boolean }> = [];
    for (const relative of (yield* fs.readDirectory(root, { recursive: true })).toSorted()) {
      const file = path.join(root, relative);
      const link = yield* fs.readLink(file).pipe(Effect.option);
      if (Option.isSome(link)) continue;
      const info = yield* fs.stat(file);
      if (info.type !== "File" || Number(info.size) < 4) continue;
      const head = yield* Effect.scoped(
        Effect.flatMap(fs.open(file), (handle) => handle.readAlloc(4)),
      );
      if (Option.isNone(head) || !machOMagic.has(Buffer.from(head.value).toString("hex"))) continue;
      found.push({
        file,
        executable: (Number(info.mode) & 0o111) !== 0 && !/\.(node|dylib|so)$/u.test(file),
      });
    }
    return found.toSorted(
      (left, right) => right.file.split("/").length - left.file.split("/").length,
    );
  });

export const signInstall = (
  session: SigningSession,
  install: string,
  executable: string,
  options: { readonly entitlements: string; readonly identifier: string },
) =>
  Effect.gen(function* () {
    const files = (yield* machOFiles(install)).filter((entry) => entry.file !== executable);
    const sign = (file: string, extra: ReadonlyArray<string>) =>
      succeed(
        "/usr/bin/codesign",
        [
          "--force",
          "--sign",
          session.identity,
          "--keychain",
          session.keychain,
          "--options",
          "runtime",
          "--timestamp",
          ...extra,
          file,
        ],
        `Signing ${file.slice(install.length + 1)}`,
      );
    yield* Effect.forEach(
      files,
      (entry) => sign(entry.file, entry.executable ? ["--entitlements", options.entitlements] : []),
      { concurrency: 4 },
    );
    yield* sign(executable, [
      "--identifier",
      options.identifier,
      "--entitlements",
      options.entitlements,
    ]);
    for (const file of [executable, ...files.map((entry) => entry.file)])
      yield* succeed("/usr/bin/codesign", ["--verify", "--strict", file], `Verifying ${file}`);
    return files.length + 1;
  });

export const codeDirectoryHash = (file: string) =>
  output("/usr/bin/codesign", ["-d", "--verbose=4", file]).pipe(
    Effect.flatMap(({ text }) => {
      const hash = /^CDHash=([0-9a-f]+)$/mu.exec(text)?.[1];
      return hash === undefined
        ? fail(`${file} carries no code directory hash`)
        : Effect.succeed(hash);
    }),
  );

export const treeCodeHash = (root: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const files = yield* machOFiles(root);
    const lines = yield* Effect.forEach(
      files.map((entry) => entry.file).toSorted(),
      (file) =>
        codeDirectoryHash(file).pipe(Effect.map((hash) => `${path.relative(root, file)} ${hash}`)),
      { concurrency: 8 },
    );
    return createHash("sha256").update(lines.join("\n")).digest("hex");
  });

const NotaryEntry = Schema.Struct({
  submission: Schema.String,
  submittedAt: Schema.String,
  codeHash: Schema.String,
  file: Schema.String,
});
const NotaryEntryJson = Schema.fromJsonString(NotaryEntry);

const SubmitResult = Schema.Struct({ id: Schema.String });
const InfoResult = Schema.Struct({ id: Schema.String, status: Schema.String });

export class NotarizationUnfinished extends Schema.TaggedError<NotarizationUnfinished>()(
  "NotarizationUnfinished",
  { reason: Schema.String },
) {
  override get message() {
    return this.reason;
  }
}

export interface Notarized {
  readonly submission: string;
  readonly resumed: boolean;
  readonly seconds: number;
  readonly submittedAt: string;
}

const ledger = Effect.gen(function* () {
  const store = yield* Config.String("EXECUTOR_PRODUCT_STORE").pipe(Config.withDefault(""));
  if (store !== sharedProductStore) return undefined;
  return yield* remoteClient.pipe(Effect.provide(FetchHttpClient.layer));
});

export const notaryLimitSeconds = Config.Number("EXECUTOR_NOTARY_LIMIT_SECONDS").pipe(
  Config.withDefault(25 * 60),
);

export const notarize = (
  session: SigningSession,
  file: string,
  entry: {
    readonly product: string;
    readonly key: string;
    readonly label: string;
    readonly codeHash: string;
  },
) =>
  Effect.gen(function* () {
    const store = yield* ledger;
    const ledgerKey = objectKey(
      `${storePrefixes.notary}${entry.product}/${entry.key}/${entry.label}.json`,
    );
    const known = store === undefined ? Option.none<string>() : yield* store.getText(ledgerKey);
    const previous = Option.isSome(known)
      ? Schema.decodeUnknownOption(NotaryEntryJson)(known.value)
      : Option.none();
    const start = yield* Clock.currentTimeMillis;
    const profile = ["--keychain-profile", notaryProfile, "--keychain", session.keychain];
    const submittedKey = objectKey(
      `${storePrefixes.notary}${entry.product}/${entry.key}/${entry.label}.submitted`,
    );
    const restored =
      Option.isSome(previous) && store !== undefined
        ? yield* store.download(submittedKey, file)
        : false;
    const reuse = restored && Option.isSome(previous) ? previous.value : undefined;
    let submission: string;
    let submittedAt: string;
    if (reuse !== undefined) {
      submission = reuse.submission;
      submittedAt = reuse.submittedAt;
      yield* Console.log(
        `notary  ${entry.label}: resuming submission ${submission} from ${submittedAt} with the bytes it submitted`,
      );
    } else {
      const submitted = yield* succeed(
        "/usr/bin/xcrun",
        ["notarytool", "submit", file, ...profile, "--output-format", "json"],
        `Submitting ${entry.label} to Apple`,
      );
      submission = Schema.decodeUnknownSync(Schema.fromJsonString(SubmitResult))(
        submitted.trim().split("\n").at(-1) ?? "",
      ).id;
      submittedAt = new Date(yield* Clock.currentTimeMillis).toISOString();
      yield* Console.log(`notary  ${entry.label}: submitted ${submission}`);
      if (store !== undefined) {
        yield* store.upload(submittedKey, file);
        yield* store.putText(
          ledgerKey,
          Schema.encodeSync(NotaryEntryJson)({
            submission,
            submittedAt,
            codeHash: entry.codeHash,
            file: file.split("/").at(-1) ?? file,
          }),
        );
      }
    }
    const limit = yield* notaryLimitSeconds;
    const elapsed = Math.round(((yield* Clock.currentTimeMillis) - Date.parse(submittedAt)) / 1000);
    const remaining = Math.max(5, limit - elapsed);
    yield* output("/usr/bin/xcrun", [
      "notarytool",
      "wait",
      submission,
      ...profile,
      "--timeout",
      `${remaining}s`,
      "--output-format",
      "json",
    ]);
    const info = yield* succeed(
      "/usr/bin/xcrun",
      ["notarytool", "info", submission, ...profile, "--output-format", "json"],
      `Reading submission ${submission}`,
    );
    const status = Schema.decodeUnknownSync(Schema.fromJsonString(InfoResult))(
      info.trim().split("\n").at(-1) ?? "",
    ).status;
    const seconds = Math.round(((yield* Clock.currentTimeMillis) - start) / 1000);
    if (status === "Accepted") {
      yield* Console.log(`notary  ${entry.label}: Accepted after ${seconds}s (${submission})`);
      return {
        submission,
        resumed: reuse !== undefined,
        seconds,
        submittedAt,
      } satisfies Notarized;
    }
    if (status === "In Progress")
      return yield* new NotarizationUnfinished({
        reason: `Apple has not finished notarizing ${entry.label} (submission ${submission}, submitted ${submittedAt}) within the ${limit} s limit. Nothing was published. Run the same build again (re-run the job, or the same products build command): it waits on submission ${submission} instead of submitting again, because the signed code is unchanged. Apple's status page: https://developer.apple.com/system-status/`,
      });
    if (store !== undefined) yield* store.remove(ledgerKey);
    const log = yield* output("/usr/bin/xcrun", ["notarytool", "log", submission, ...profile]);
    return yield* fail(
      `Apple answered ${status} for ${entry.label} (submission ${submission}): ${log.text.slice(0, 1500)}`,
    );
  });

const unreachable = (text: string) => {
  const network = /NSURLErrorDomain Code=(-1001|-1004|-1005|-1009)\b/u.exec(text);
  if (network !== null) return `NSURLErrorDomain ${network[1]}`;
  const status = /\b(?:Status Code|statusCode|status code)\s*[:=]\s*(5\d\d)\b/iu.exec(text);
  return status === null ? undefined : `HTTP ${status[1]}`;
};

export const staple = (file: string) =>
  Effect.gen(function* () {
    const waits = [10, 20, 40, 80];
    let attempt = 1;
    for (;;) {
      const result = yield* output("/usr/bin/xcrun", ["stapler", "staple", "-v", file]);
      if (result.code === 0) {
        if (attempt > 1) yield* Console.log(`staple  ${file}: stapled on attempt ${attempt}`);
        return attempt;
      }
      const cause = unreachable(result.text);
      const wait = waits[attempt - 1];
      if (cause === undefined || wait === undefined)
        return yield* fail(
          `Stapling ${file} failed on attempt ${attempt}: ${result.text.slice(-800)}`,
        );
      yield* Console.log(
        `retry   stapling ${file}: Apple's ticket service was unreachable (${cause}); attempt ${attempt + 1} in ${wait} s`,
      );
      yield* Effect.sleep(Duration.seconds(wait));
      attempt += 1;
    }
  });

export const gatekeeper = (file: string, kind: "execute" | "open" | "install") =>
  output("/usr/sbin/spctl", [
    "--assess",
    "--type",
    kind,
    ...(kind === "open" ? ["--context", "context:primary-signature"] : []),
    "--verbose=4",
    file,
  ]);

export const run = succeed;
export const runOutput = output;
