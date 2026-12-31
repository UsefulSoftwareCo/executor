import { Effect, FileSystem, Path, Schedule, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { chunkLoader, embeddedChunks, onDemandChunks } from "./cli-chunks.ts";

const output = (
  command: string,
  args: ReadonlyArray<string>,
  env: Readonly<Record<string, string>>,
) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const child = yield* spawner.spawn(
      ChildProcess.make(command, args, {
        env: { PATH: "/usr/bin:/bin", ...env },
        extendEnv: false,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        forceKillAfter: "5 seconds",
      }),
    );
    const [text, code] = yield* Effect.all(
      [child.all.pipe(Stream.decodeText(), Stream.mkString), child.exitCode],
      { concurrency: 2 },
    );
    return { text, succeeded: Number(code) === 0 };
  }).pipe(Effect.scoped);

const chunkLoads = (executable: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "executor-chunks-" });
    const code = yield* fs.readFile(executable);
    const { cli, onDemand } = onDemandChunks(embeddedChunks(code));
    const loader = path.join(path.dirname(executable), `load-chunks-${path.basename(executable)}`);
    yield* Effect.acquireRelease(fs.writeFile(loader, chunkLoader(code), { mode: 0o755 }), () =>
      Effect.ignore(fs.remove(loader)),
    );
    // external: macOS on Apple silicon runs only signed code, and the loader's changed bytes void the release's signature.
    if (process.platform === "darwin") {
      const signed = yield* output("/usr/bin/codesign", ["--force", "--sign", "-", loader], {
        HOME: home,
      });
      if (!signed.succeeded)
        return {
          loaded: 0,
          problems: [`the copy that loads each chunk could not be signed: ${signed.text.trim()}`],
        };
    }
    const problems = yield* Effect.forEach(
      onDemand,
      (chunk) =>
        Effect.map(output(loader, [cli, chunk], { HOME: home }), ({ text, succeeded }) =>
          succeeded ? [] : [`${chunk} does not load: ${text.trim().slice(-600)}`],
        ),
      { concurrency: 8 },
    );
    return { loaded: onDemand.length, problems: problems.flat() };
  }).pipe(Effect.scoped);

// external: @napi-rs/keyring loads its native part from NAPI_RS_NATIVE_LIBRARY_PATH when that is set, so all of its own JavaScript still runs.
const nativePart = `const { readFileSync, writeFileSync } = require("node:fs");
const file = process.env.KEY_STORE_FILE;
const read = () => JSON.parse(readFileSync(file, "utf8"));
exports.AsyncEntry = class {
  constructor(service, account) { this.key = service + "/" + account; }
  async getPassword() { return read()[this.key] ?? null; }
  async setPassword(password) { writeFileSync(file, JSON.stringify({ ...read(), [this.key]: password })); }
  async deletePassword() { writeFileSync(file, JSON.stringify({ ...read(), [this.key]: undefined })); }
};
`;

const Installation = Schema.fromJsonString(
  Schema.Struct({ id: Schema.String, state: Schema.String }),
);
const Store = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));
const keysService = "com.usefulsoftware.executor.v2";

class KeyStoreUnready extends Schema.TaggedError<KeyStoreUnready>()("KeyStoreUnready", {
  message: Schema.String,
}) {}

export const replacedNativePart = (home: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const store = path.join(home, "store.json");
    const library = path.join(home, "keyring.cjs");
    yield* fs.writeFileString(library, nativePart);
    yield* fs.writeFileString(store, "{}");
    return {
      env: { KEY_STORE_FILE: store, NAPI_RS_NATIVE_LIBRARY_PATH: library },
      entry: (service: string, account: string) =>
        fs.readFileString(store).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Store)),
          Effect.map((saved) => saved[`${service}/${account}`]),
        ),
    };
  });

// external: macOS finds a person's keychains and their settings through HOME, so a keychain made under another HOME is the only one a process started there can reach.
const temporaryKeychain = (home: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const keychain = path.join(home, "Library/Keychains/release-check.keychain-db");
    const security = (...args: ReadonlyArray<string>) =>
      output("/usr/bin/security", args, { HOME: home });
    const change = (...args: ReadonlyArray<string>) =>
      Effect.flatMap(security(...args), ({ text, succeeded }) =>
        succeeded
          ? Effect.void
          : new KeyStoreUnready({ message: `security ${args[0]} failed: ${text.trim()}` }),
      );
    const inReach = Effect.gen(function* () {
      const listed = yield* Effect.forEach(["default-keychain", "list-keychains"], (list) =>
        security(list, "-d", "user"),
      );
      const lines = listed
        .flatMap(({ text }) => text.split("\n"))
        .filter((line) => /"\//u.test(line));
      return {
        own: lines.filter((line) => line.includes(`/${path.basename(home)}/`)),
        others: lines.filter((line) => !line.includes(`/${path.basename(home)}/`)),
      };
    });
    const before = yield* inReach;
    if (before.others.length > 0)
      return yield* new KeyStoreUnready({
        message:
          "This Mac's own keychains are in reach of a temporary home folder, so the key store check stopped before it changed any keychain setting",
      });
    for (const folder of ["Library/Keychains", "Library/Preferences"])
      yield* fs.makeDirectory(path.join(home, folder), { recursive: true });
    const password = crypto.randomUUID();
    yield* Effect.acquireRelease(change("create-keychain", "-p", password, keychain), () =>
      security("delete-keychain", keychain).pipe(Effect.timeout("10 seconds"), Effect.ignore),
    );
    yield* change("list-keychains", "-d", "user", "-s", keychain);
    yield* change("default-keychain", "-d", "user", "-s", keychain);
    yield* change("set-keychain-settings", keychain);
    yield* change("unlock-keychain", "-p", password, keychain);
    const after = yield* inReach;
    if (after.others.length > 0 || after.own.length !== 2)
      return yield* new KeyStoreUnready({
        message: "The key store check could not make its temporary keychain the only one in use",
      });
    return {
      env: {},
      entry: (service: string, account: string) =>
        Effect.map(
          security("find-generic-password", "-s", service, "-a", account, keychain),
          ({ text, succeeded }) => (succeeded ? text : undefined),
        ),
    };
  });

export const startServer = (
  executable: string,
  home: string,
  env: Readonly<Record<string, string>>,
  readyWhen: string,
  mode: "foreground" | "stdio" = "foreground",
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const log = yield* fs.makeTempFile({ directory: home, prefix: "serve-" });
    const server = yield* spawner.spawn(
      ChildProcess.make(executable, mode === "stdio" ? ["serve", "--stdio"] : ["serve"], {
        env: {
          HOME: home,
          TMPDIR: home,
          PATH: "/usr/bin:/bin",
          EXECUTOR_DATA_DIR: path.join(home, "data"),
          EXECUTOR_PORT: "0",
          EXECUTOR_NO_UPDATE_CHECK: "1",
          DO_NOT_TRACK: "1",
          ...env,
        },
        extendEnv: false,
        stdin: mode === "stdio" ? "pipe" : "ignore",
        stdout: "pipe",
        stderr: "pipe",
        forceKillAfter: "30 seconds",
      }),
    );
    yield* Effect.forkScoped(server.all.pipe(Stream.run(fs.sink(log))));
    const ready = fs.readFileString(log).pipe(
      Effect.filterOrFail((output) => output.includes(readyWhen)),
      Effect.retry(Schedule.spaced("200 millis")),
      Effect.as(true),
    );
    const started = yield* Effect.raceFirst(ready, Effect.as(server.exitCode, false)).pipe(
      Effect.timeoutOrElse({ duration: "2 minutes", orElse: () => Effect.succeed(false) }),
    );
    return { started, output: yield* fs.readFileString(log) };
  });

export const keyStoreProblems = (executable: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "executor-keys-" });
    const data = path.join(home, "data");
    const store = yield* process.platform === "darwin"
      ? temporaryKeychain(home)
      : replacedNativePart(home);
    const startProblem = (when: string) =>
      startServer(executable, home, store.env, '"Local server ready"').pipe(
        Effect.scoped,
        Effect.map(({ started, output }) =>
          started ? [] : [`serve does not start ${when}: ${output.slice(-2000)}`],
        ),
      );
    const kept = Effect.gen(function* () {
      const installation = yield* fs
        .readFileString(path.join(data, "installation.json"))
        .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Installation)));
      return {
        ...installation,
        saved: yield* store.entry(keysService, installation.id),
        inFile: yield* fs.exists(path.join(data, "keys.json")),
      };
    });
    const unstarted = yield* startProblem("in a new data folder");
    if (unstarted.length > 0) return unstarted;
    const first = yield* kept;
    if (first.state !== "ready" || first.inFile || first.saved === undefined)
      return [
        `serve did not keep its new keys in the OS key store: installation.json says ${first.state}, keys.json ${first.inFile ? "exists" : "does not exist"}, and the store holds ${first.saved === undefined ? "no entry" : "an entry"} for them`,
      ];
    const stuck = yield* startProblem("again with its saved keys");
    if (stuck.length > 0) return stuck;
    const second = yield* kept;
    return JSON.stringify(second) === JSON.stringify(first)
      ? []
      : ["serve changed its saved keys when it started again"];
  }).pipe(Effect.scoped);

const withinLimit = <A, E, R>(
  step: string,
  check: Effect.Effect<A, E, R>,
  stopped: (problem: string) => A,
) =>
  check.pipe(
    Effect.timeoutOrElse({
      duration: "5 minutes",
      orElse: () => Effect.succeed(stopped(`it was stopped after 5 minutes of ${step}`)),
    }),
  );

export const installedCli = (executable: string) =>
  Effect.gen(function* () {
    const chunks = yield* withinLimit(
      "loading each of its chunks",
      chunkLoads(executable),
      (problem) => ({ loaded: 0, problems: [problem] }),
    );
    if (chunks.problems.length > 0) return chunks;
    return {
      ...chunks,
      problems: yield* withinLimit(
        "starting twice with its keys in a key store",
        keyStoreProblems(executable),
        (problem) => [problem],
      ),
    };
  });
