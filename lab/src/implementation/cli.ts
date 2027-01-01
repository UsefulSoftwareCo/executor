import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  Clock,
  Deferred,
  Effect,
  Exit,
  FileSystem,
  Option,
  Path,
  Redacted,
  Ref,
  Schedule,
  Schema,
  Scope,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { NetAddress } from "effect/net";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import {
  type CliDriver,
  type CliResult,
  type CliRunOptions,
  type CliStartOptions,
  type GitRunOptions,
  type CommandRecord,
  type RunningCommand,
  evidenceFiles,
  JourneyStepFailed,
  journeyDefaults,
  ServiceRegistration,
} from "../contracts/journey.ts";
import { stdioAgent } from "./cli-mcp.ts";
import { makeNormaliser, type Normaliser } from "./normalise.ts";
import { offlineEnvironment } from "../contracts/offline.ts";
import { scaled, scaledText } from "../contracts/time-scale.ts";

const dataDirectoryName = "cli-data";
const browserOpeners = ["xdg-open", "open"] as const;

const failed = (step: string, detail: string) =>
  new JourneyStepFailed({ surface: "cli", step, detail });

const shown = (args: ReadonlyArray<string>) =>
  [
    "executor",
    ...args.map((arg) => (/^[\w@%+=:,./-]+$/u.test(arg) ? arg : JSON.stringify(arg))),
  ].join(" ");

export const gitCredentialHelper = [
  "-c",
  "credential.helper=",
  "-c",
  "credential.helper=!executor apps credential",
  "-c",
  "credential.useHttpPath=true",
] as const;

const gitContained = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.abbrev=40",
] as const;

const gitCommands = new Set([
  "clone",
  "add",
  "commit",
  "push",
  "pull",
  "log",
  "status",
  "rev-parse",
]);

const gitFlag =
  /^(?:-q|--quiet|--oneline|-\d+|--porcelain|--short|--stat|--name-only|--ff-only|--no-edit|--format=\S*)$/u;

export const gitRefusal = (args: ReadonlyArray<string>, directory: string | undefined) => {
  const [command, ...rest] = args;
  if (command === undefined || !gitCommands.has(command))
    return `git ${command ?? ""} is not one of the commands a journey may run: ${[...gitCommands].join(", ")}`;
  if (
    directory !== undefined &&
    (directory === "" ||
      directory.startsWith("/") ||
      directory.split("/").some((part) => part === ".." || part === "."))
  )
    return `git runs only inside the journey's working directory, not in ${directory}`;
  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index]!;
    if (arg === "-m") {
      index++;
      continue;
    }
    if (arg.startsWith("-") && !gitFlag.test(arg))
      return `git ${command} ${arg} is not a flag a journey may pass`;
    if (
      command === "clone" &&
      !arg.startsWith("-") &&
      /^[a-z][a-z0-9+.-]*:/iu.test(arg) &&
      !/^https?:\/\//u.test(arg)
    )
      return `git clone reaches Executor only over http or https, not ${arg}`;
  }
  return undefined;
};

const shownGit = (args: ReadonlyArray<string>, directory: string | undefined) => {
  const command = [
    "git",
    ...args.map((arg) => (/^[\w@%+=:,./-]+$/u.test(arg) ? arg : JSON.stringify(arg))),
  ].join(" ");
  return directory === undefined ? command : `(cd ${directory} && ${command})`;
};

const userCode = /\b[BCDFGHJKLMNPQRSTVWXZ]{4}-?[BCDFGHJKLMNPQRSTVWXZ]{4}\b/gu;

export const redactCodes = (text: string) => text.replace(userCode, "<user-code>");

const sortKey = (item: unknown, key: string) =>
  typeof item === "object" && item !== null && key in item ? String(Reflect.get(item, key)) : "";

const block = (label: string, text: string) =>
  text.length === 0
    ? []
    : [
        `${label}:`,
        ...text
          .replace(/\n$/u, "")
          .split("\n")
          .map((line) => `  ${line}`),
      ];

type Waiting = {
  readonly matches: (text: string) => boolean;
  readonly found: Deferred.Deferred<string | undefined>;
};

export const openCli = (options: {
  readonly checkout: string;
  readonly directory: string;
  readonly host: string | undefined;
  readonly apiKey: Redacted.Redacted<string> | undefined;
  readonly normaliser: Normaliser;
  readonly service?: { readonly dataDirectory: string };
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const outer = yield* Effect.scope;
    const home = path.join(options.directory, "home");
    const work = path.join(options.directory, "work");
    const data = options.service?.dataDirectory ?? path.join(options.directory, dataDirectoryName);
    const shims = path.join(options.directory, "browser-shims");
    const launches = path.join(options.directory, "browser-launches.txt");
    yield* fs.makeDirectory(home, { recursive: true }).pipe(Effect.orDie);
    yield* fs.makeDirectory(work, { recursive: true }).pipe(Effect.orDie);
    yield* fs.makeDirectory(shims, { recursive: true }).pipe(Effect.orDie);
    yield* fs
      .writeFileString(
        path.join(shims, "executor"),
        `#!/bin/sh\nexec node ${JSON.stringify(path.join(options.checkout, "apps/local/server/src/bin.ts"))} "$@"\n`,
        { mode: 0o755 },
      )
      .pipe(Effect.orDie);
    for (const opener of browserOpeners)
      yield* fs
        .writeFileString(
          path.join(shims, opener),
          `#!/bin/sh\nprintf '%s\\n' "$1" >> ${JSON.stringify(launches)}\n`,
          { mode: 0o755 },
        )
        .pipe(Effect.orDie);
    const lines = yield* Ref.make<ReadonlyArray<string>>([]);
    const commands = yield* Ref.make<ReadonlyArray<CommandRecord>>([]);
    const gitNoted = yield* Ref.make(false);

    const environment = (runOptions?: CliRunOptions) => {
      const withHost = (runOptions?.host ?? "instance") === "instance";
      return {
        PATH: `${shims}:${process.env.PATH ?? "/usr/bin:/bin"}`,
        HOME: home,
        TZ: journeyDefaults.timezoneId,
        LANG: "C.UTF-8",
        LC_ALL: "C.UTF-8",
        NO_COLOR: "1",
        COLUMNS: String(journeyDefaults.columns),
        ...offlineEnvironment,
        EXECUTOR_DATA_DIR: data,
        EXECUTOR_KEY_STORAGE: "file",
        ...(runOptions?.port === "setting" ? {} : { EXECUTOR_PORT: "0" }),
        ...(withHost && options.host !== undefined ? { EXECUTOR_HOST: options.host } : {}),
        ...(withHost && options.apiKey !== undefined
          ? { EXECUTOR_API_KEY: Redacted.value(options.apiKey) }
          : {}),
        ...runOptions?.environment,
      };
    };

    const spawn = (
      args: ReadonlyArray<string>,
      env: Record<string, string>,
      stdin: "ignore" | "pipe" = "ignore",
      executable = "node",
    ) =>
      spawner.spawn(
        ChildProcess.make(
          executable,
          [path.join(options.checkout, "apps/local/server/src/bin.ts"), ...args],
          {
            cwd: work,
            extendEnv: false,
            env,
            stdin,
            stdout: "pipe",
            stderr: "pipe",
          },
        ),
      );

    const spawnGit = (args: ReadonlyArray<string>, directory: string | undefined) =>
      spawner.spawn(
        ChildProcess.make("git", [...gitCredentialHelper, ...gitContained, ...args], {
          cwd: directory === undefined ? work : path.join(work, directory),
          extendEnv: false,
          env: {
            ...environment(),
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_CONFIG_GLOBAL: "/dev/null",
            GIT_TERMINAL_PROMPT: "0",
            GIT_AUTHOR_NAME: "Lab Person",
            GIT_AUTHOR_EMAIL: "person@lab.invalid",
            GIT_COMMITTER_NAME: "Lab Person",
            GIT_COMMITTER_EMAIL: "person@lab.invalid",
          },
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        }),
      );

    const registration = fs
      .readFileString(path.join(data, "server.json"))
      .pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(ServiceRegistration))),
        Effect.option,
      );
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        const before = yield* registration;
        if (Option.isNone(before)) return;
        yield* Effect.scoped(
          spawn(["service", "stop"], environment()).pipe(
            Effect.flatMap((child) => child.exitCode),
            Effect.timeout(`${scaled(journeyDefaults.commandWithinSeconds)} seconds`),
          ),
        ).pipe(Effect.ignore);
        const after = yield* registration;
        if (Option.isNone(after)) return;
        const { pid, group } = after.value;
        yield* Effect.sync(() => {
          try {
            process.kill(group === true ? -pid : pid, "SIGKILL");
          } catch {
            return;
          }
        });
      }),
    );

    const transcript = Ref.get(lines).pipe(Effect.map((all) => `${all.join("\n")}\n`));
    yield* Effect.addFinalizer(() =>
      transcript.pipe(
        Effect.flatMap((text) =>
          fs.writeFileString(path.join(options.directory, evidenceFiles.transcript), text),
        ),
        Effect.ignore,
      ),
    );
    yield* Effect.addFinalizer(() =>
      Ref.get(commands).pipe(
        Effect.flatMap((all) =>
          fs.writeFileString(
            path.join(options.directory, evidenceFiles.commands),
            `${JSON.stringify(all, null, 2)}\n`,
          ),
        ),
        Effect.ignore,
      ),
    );

    const masked = (text: string, runOptions?: CliRunOptions) =>
      (runOptions?.masked ?? []).reduce(
        (shown, entry) => shown.replaceAll(entry.text, entry.as),
        text,
      );
    const mask = (text: string, runOptions?: CliRunOptions) =>
      masked(redactCodes(options.normaliser.text(text)), runOptions);
    const notes = (runOptions?: CliRunOptions) =>
      (runOptions?.masked ?? []).map((entry) => `(${entry.as} stands for ${entry.because})`);

    const start = (args: ReadonlyArray<string>, startOptions?: CliStartOptions) =>
      begin(
        mask(shown(args), startOptions),
        spawn(args, environment(startOptions), "ignore", startOptions?.executable),
        startOptions,
      );

    const begin = (
      command: string,
      spawned: ReturnType<typeof spawn>,
      startOptions?: CliStartOptions,
    ) =>
      Effect.gen(function* () {
        const within = `${scaled(journeyDefaults.commandWithinSeconds)} seconds` as const;
        const shownWithin = scaledText(journeyDefaults.commandWithinSeconds);
        const log = startOptions?.stderr === "log";
        const scope = yield* Scope.fork(outer, "sequential");
        const begun = yield* Clock.currentTimeMillis;
        const child = yield* spawned.pipe(
          Scope.provide(scope),
          Effect.mapError((error) => failed(command, error.message)),
        );

        const follow = (stream: typeof child.stdout) =>
          Effect.gen(function* () {
            const soFar = yield* Ref.make("");
            const over = yield* Ref.make(false);
            const waiting = yield* Ref.make<ReadonlyArray<Waiting>>([]);
            const ended = yield* Deferred.make<void>();
            const settle = Effect.gen(function* () {
              const text = yield* Ref.get(soFar);
              const closed = yield* Ref.get(over);
              const due = yield* Ref.modify(waiting, (all) => [
                all.filter((entry) => closed || entry.matches(text)),
                all.filter((entry) => !closed && !entry.matches(text)),
              ]);
              yield* Effect.forEach(
                due,
                (entry) => Deferred.succeed(entry.found, entry.matches(text) ? text : undefined),
                { discard: true },
              );
            });
            yield* stream.pipe(
              Stream.decodeText,
              Stream.runForEach((chunk) =>
                Ref.update(soFar, (all) => all + chunk).pipe(Effect.andThen(settle)),
              ),
              Effect.ignore,
              Effect.ensuring(
                Ref.set(over, true).pipe(
                  Effect.andThen(settle),
                  Effect.andThen(Deferred.succeed(ended, undefined)),
                ),
              ),
              Effect.forkIn(scope),
            );
            const until = (what: string, matches: (text: string) => boolean) =>
              Effect.gen(function* () {
                const found = yield* Deferred.make<string | undefined>();
                yield* Ref.update(waiting, (all) => [...all, { matches, found }]);
                yield* settle;
                return yield* Deferred.await(found).pipe(
                  Effect.timeoutOrElse({
                    duration: within,
                    orElse: () =>
                      Effect.fail(failed(command, `did not print ${what} within ${shownWithin}`)),
                  }),
                );
              });
            return { text: Ref.get(soFar), ended: Deferred.await(ended), until };
          });
        const out = yield* follow(child.stdout);
        const err = yield* follow(child.stderr);
        const stopped = yield* Ref.make(false);

        const finish = Effect.gen(function* () {
          const [exitCode] = yield* Effect.all([child.exitCode, out.ended, err.ended], {
            concurrency: "unbounded",
          }).pipe(
            Effect.timeoutOrElse({
              duration: within,
              orElse: () => Effect.fail(failed(command, `did not exit within ${shownWithin}`)),
            }),
            Effect.mapError((error) =>
              Schema.is(JourneyStepFailed)(error) ? error : failed(command, error.message),
            ),
          );
          const ended = yield* Clock.currentTimeMillis;
          const stdout = yield* out.text;
          const stderr = yield* err.text;
          const wasStopped = yield* Ref.get(stopped);
          const parsed = Option.getOrUndefined(
            Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))(stdout),
          );
          const key = startOptions?.unorderedBy;
          const ordered =
            key !== undefined && Array.isArray(parsed)
              ? parsed.toSorted((left: unknown, right: unknown) =>
                  sortKey(left, key) < sortKey(right, key) ? -1 : 1,
                )
              : parsed;
          const field = startOptions?.unsettled;
          const recorded =
            field !== undefined && Array.isArray(ordered)
              ? ordered.map((item: unknown) =>
                  typeof item === "object" && item !== null && field in item
                    ? { ...item, [field]: "<unsettled>" }
                    : item,
                )
              : ordered;
          const result: CliResult = {
            command,
            exitCode: Number(exitCode),
            stdout:
              recorded === undefined
                ? mask(stdout, startOptions)
                : masked(
                    redactCodes(`${JSON.stringify(options.normaliser.value(recorded), null, 2)}\n`),
                    startOptions,
                  ),
            stderr: log ? "" : mask(stderr, startOptions),
            rawStdout: stdout,
            durationMs: ended - begun,
            stopped: wasStopped,
          };
          yield* Ref.update(commands, (all) => [
            ...all,
            {
              command,
              exitCode: result.exitCode,
              durationMs: result.durationMs,
              stopped: wasStopped,
            },
          ]);
          yield* Ref.update(lines, (all) => [
            ...all,
            `$ ${result.command}`,
            ...(log
              ? ["(runs until stopped with Ctrl+C; its log on stderr is not shown)"]
              : wasStopped
                ? ["(stopped with Ctrl+C by the journey while it was still running)"]
                : []),
            ...(key === undefined
              ? []
              : [`(listed in the product's own order; shown sorted by ${key})`]),
            ...(field === undefined
              ? []
              : [
                  `(${field} is set some time after the command that changed it returns; shown as <unsettled>)`,
                ]),
            ...notes(startOptions),
            ...block("stdout", result.stdout),
            ...block("stderr", result.stderr),
            `exit ${result.exitCode}`,
            "",
          ]);
          yield* Scope.close(scope, Exit.void);
          return result;
        });
        const result = yield* Effect.cached(finish);

        const stdoutUntil = (text: string) =>
          out
            .until(text, (all) => all.includes(text))
            .pipe(
              Effect.flatMap((found) =>
                found === undefined
                  ? out.text.pipe(
                      Effect.flatMap((all) =>
                        Effect.fail(failed(command, `exited before printing ${text}:\n${all}`)),
                      ),
                    )
                  : Effect.succeed(mask(found, startOptions)),
              ),
            );
        const stderrUntil = (pattern: RegExp) =>
          err
            .until(String(pattern), (all) => all.match(pattern) !== null)
            .pipe(Effect.map((found) => found?.match(pattern) ?? undefined));
        const stop = Ref.set(stopped, true).pipe(
          Effect.andThen(
            child
              .kill({ killSignal: "SIGINT" })
              .pipe(Effect.mapError((error) => failed(command, error.message))),
          ),
          Effect.andThen(result),
        );
        const stderrSoFar = err.text.pipe(Effect.map((text) => mask(text, startOptions)));
        return {
          stdoutUntil,
          stderrUntil,
          stderrSoFar,
          stderrEnded: err.ended,
          result,
          stop,
        } satisfies RunningCommand;
      });

    const mcp = (args: ReadonlyArray<string>, runOptions?: CliRunOptions) =>
      Effect.gen(function* () {
        const command = mask(shown(args), runOptions);
        const scope = yield* Scope.fork(outer, "sequential");
        const child = yield* spawn(args, environment(runOptions), "pipe").pipe(
          Scope.provide(scope),
          Effect.mapError((error) => failed(command, error.message)),
        );
        return yield* stdioAgent({
          command,
          child,
          scope,
          normaliser: options.normaliser,
          mask: (text) => mask(text, runOptions),
          record: (recorded) =>
            Ref.update(lines, (all) => [
              ...all,
              ...recorded.slice(0, 1),
              ...notes(runOptions),
              ...recorded.slice(1),
            ]),
        });
      });

    const run = (args: ReadonlyArray<string>, runOptions?: CliRunOptions) =>
      start(args, runOptions).pipe(Effect.flatMap((running) => running.result));

    const git = (args: ReadonlyArray<string>, gitOptions?: GitRunOptions) =>
      Effect.gen(function* () {
        const refused = gitRefusal(args, gitOptions?.in);
        if (refused !== undefined) return yield* Effect.die(new Error(refused));
        const noted = yield* Ref.getAndSet(gitNoted, true);
        if (!noted)
          yield* Ref.update(lines, (all) => [
            ...all,
            "(git runs with Executor's credential helper, as executor apps git documents: -c credential.helper= -c credential.helper='!executor apps credential' -c credential.useHttpPath=true)",
            "",
          ]);
        const shownOptions: CliStartOptions =
          gitOptions?.masked === undefined ? {} : { masked: gitOptions.masked };
        const running = yield* begin(
          mask(shownGit(args, gitOptions?.in), shownOptions),
          spawnGit(args, gitOptions?.in),
          shownOptions,
        );
        return yield* running.result;
      });

    const forgetSignIns = (host: string) =>
      Effect.scoped(
        Effect.gen(function* () {
          const child = yield* spawner.spawn(
            ChildProcess.make(
              "node",
              [
                "--input-type=module",
                "-e",
                `import { Entry } from "@napi-rs/keyring";
for (const service of ["Executor Registry", "Executor Tools", "Executor Registry Git"])
  try { new Entry(service, process.argv[1]).deletePassword(); } catch {}`,
                host,
              ],
              {
                cwd: options.checkout,
                extendEnv: false,
                env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home },
                stdin: "ignore",
                stdout: "ignore",
                stderr: "ignore",
              },
            ),
          );
          yield* child.exitCode;
        }),
      ).pipe(Effect.ignore);

    const json = (result: CliResult) =>
      Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(result.stdout).pipe(
        Effect.mapError(() => failed(result.command, "stdout is not JSON")),
      );

    const browserLaunches = fs.readFileString(launches).pipe(
      Effect.map((text) => text.split("\n").filter((line) => line.length > 0)),
      Effect.orElseSucceed(() => []),
    );

    return {
      run,
      start,
      git,
      json,
      mcp,
      forgetSignIns,
      directory: work,
      transcript,
      browserLaunches,
    } satisfies CliDriver;
  });

export const checkoutCli = (options: {
  readonly host: string;
  readonly files?: Readonly<Record<string, string>>;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "executor-cli-" });
    const cli = yield* openCli({
      checkout: fileURLToPath(new URL("../../../", import.meta.url)),
      directory,
      host: options.host,
      apiKey: undefined,
      normaliser: makeNormaliser({ t0: undefined, paths: {} }),
    });
    for (const [name, content] of Object.entries(options.files ?? {}))
      yield* fs.writeFileString(`${cli.directory}/${name}`, content);
    return cli;
  }).pipe(Effect.orDie, Effect.provide(NodeServices.layer));

export const writeCliFiles = (
  cli: Pick<CliDriver, "directory">,
  files: Readonly<Record<string, string>>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    for (const [name, content] of Object.entries(files)) {
      const file = path.join(cli.directory, name);
      yield* fs.makeDirectory(path.dirname(file), { recursive: true });
      yield* fs.writeFileString(file, content);
    }
  }).pipe(Effect.orDie, Effect.provide(NodeServices.layer));

export const lockedSignInStore = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "locked-store-" });
  yield* fs.writeFileString(path.join(directory, "busctl"), "#!/bin/sh\necho 'b true'\n", {
    mode: 0o755,
  });
  return { PATH: `${directory}:${process.env.PATH ?? "/usr/bin:/bin"}` };
}).pipe(Effect.orDie, Effect.provide(NodeServices.layer));

const unansweredKeyring = `export class AsyncEntry {
  getPassword() {
    return new Promise(() => {});
  }
}
`;

export const scriptInstall = (releases: { readonly current: string; readonly previous: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = path.join(yield* fs.makeTempDirectoryScoped(), "runtime");
    const executable = (release: string) => path.join(root, "versions", release, "executor");
    for (const name of ["current", "previous"] as const) {
      yield* fs.makeDirectory(path.dirname(executable(releases[name])), { recursive: true });
      yield* fs.symlink(path.join("versions", releases[name]), path.join(root, name));
    }
    // external: Node reports the file it was started from, and the command line finds its install by it.
    yield* fs.copyFile(process.execPath, executable(releases.current));
    yield* fs.writeFileString(executable(releases.previous), "#!/bin/sh\n", { mode: 0o755 });
    return {
      executable: executable(releases.current),
      current: fs.readLink(path.join(root, "current")).pipe(Effect.map(path.basename)),
    };
  }).pipe(Effect.provide(NodeServices.layer));

export const unfinishedData = (cli: Pick<CliDriver, "directory">) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = path.join(cli.directory, "..", dataDirectoryName);
    const finished = path.join(directory, "executor.pglite", "PG_VERSION");
    const aside = path.join(directory, "PG_VERSION");
    return {
      unfinish: fs.rename(finished, aside).pipe(Effect.orDie),
      finish: fs.rename(aside, finished).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(NodeServices.layer));

export const npmRelease = (options: {
  readonly installed: string;
  readonly version: string;
  readonly download: Effect.Effect<"the archive" | "other bytes" | "an error">;
  readonly launcher?: "from before it kept named versions";
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const checkout = fileURLToPath(new URL("../../../", import.meta.url));
    const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "npm-release-" });
    const platform = `${process.platform}-${process.arch}`;
    const archived = path.join(scratch, "archive.tgz");
    yield* fs.makeDirectory(path.join(scratch, "package"));
    yield* fs.writeFileString(
      path.join(scratch, "package", "executor"),
      `#!/bin/sh\nEXECUTOR_BUILD_VERSION=${options.version} exec node ${JSON.stringify(path.join(checkout, "apps/local/server/src/bin.ts"))} "$@"\n`,
      { mode: 0o755 },
    );
    yield* spawner.exitCode(
      ChildProcess.make("tar", ["-czf", archived, "package"], { cwd: scratch }),
    );
    const archive = yield* fs.readFile(archived);
    const packageOf = (version: string) => path.join(scratch, "npm", version);
    for (const version of [options.installed, options.version]) {
      yield* fs.copy(path.join(checkout, "apps/cli/launcher"), packageOf(version));
      yield* fs.rename(
        path.join(packageOf(version), "npm-launcher.mjs"),
        path.join(packageOf(version), "bin.mjs"),
      );
      yield* fs.chmod(path.join(packageOf(version), "bin.mjs"), 0o755);
      yield* fs.writeFileString(
        path.join(packageOf(version), "package.json"),
        JSON.stringify({
          name: "executor",
          version,
          runtimes: { [platform]: createHash("sha256").update(archive).digest("hex") },
        }),
      );
    }
    if (options.launcher !== undefined) {
      const launcher = path.join(packageOf(options.version), "bin.mjs");
      const text = yield* fs.readFileString(launcher);
      yield* fs.writeFileString(launcher, text.replaceAll("EXECUTOR_LAUNCHER_KEEP", "UNKNOWN"));
    }
    const bin = path.join(scratch, "bin");
    const command = path.join(bin, "executor");
    const servedWhileInstalling = path.join(scratch, "served-while-installing");
    yield* fs.makeDirectory(bin);
    yield* fs.symlink(path.join(packageOf(options.installed), "bin.mjs"), command);
    for (const manager of ["npm", "pnpm"])
      yield* fs.writeFileString(
        path.join(bin, manager),
        `#!/bin/sh
if [ "$2" = "-g" ] || { [ "$npm_config_global" = true ] && [ "$2" != "--global=false" ]; }; then
  [ -e "$EXECUTOR_DATA_DIR/server.json" ] && touch ${JSON.stringify(servedWhileInstalling)}
  exec ln -sf ${JSON.stringify(path.join(packageOf(options.version), "bin.mjs"))} ${JSON.stringify(command)}
fi
mkdir node_modules && cp -R ${JSON.stringify(packageOf(options.version))} node_modules/executor
`,
        { mode: 0o755 },
      );
    const server = yield* NodeHttpServer.make(() => createServer(), {
      host: "127.0.0.1",
      port: 0,
    });
    yield* server.serve(
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        if (!request.url.includes("/releases/"))
          return HttpServerResponse.jsonUnsafe({ version: options.version });
        const answer = yield* options.download;
        return answer === "an error"
          ? HttpServerResponse.empty({ status: 503 })
          : HttpServerResponse.uint8Array(
              answer === "the archive" ? archive : archive.slice(0, archive.length / 2),
            );
      }),
    );
    const port = NetAddress.isInetAddressV4(server.address) ? server.address.port : 0;
    const url = `http://127.0.0.1:${port}`;
    return {
      environment: {
        EXECUTOR_BUILD_VERSION: options.installed,
        EXECUTOR_NPM_REGISTRY: url,
        EXECUTOR_DOWNLOAD_URL: `${url}/releases`,
        PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
      },
      installed: fs
        .readLink(command)
        .pipe(Effect.map((target) => path.basename(path.dirname(target)))),
      servedWhileInstalling: fs.exists(servedWhileInstalling),
    };
  }).pipe(Effect.orDie, Effect.provide(NodeServices.layer));

export const pnpmInstall = (
  cli: Pick<CliDriver, "directory">,
  options: {
    readonly version: string;
    readonly started:
      | "pnpm 10"
      | "pnpm 11"
      | "pnpm 11 dlx"
      | "a project"
      | "a pnpm project"
      | "a pnpm project with .pnpm beside it"
      | "a pnpm project with a shared store";
  },
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const checkout = fileURLToPath(new URL("../../../", import.meta.url));
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "pnpm-install-" });
    const shared = `store/v11/links/@/executor/${options.version}/${"e8".repeat(32)}/node_modules`;
    const project = "project/node_modules";
    const layout: { readonly stored: string; readonly linked?: string } = {
      "pnpm 10": { stored: `global/5/.pnpm/executor@${options.version}/node_modules` },
      "pnpm 11": { stored: shared, linked: `global/v11/${"00fe".repeat(16)}/node_modules` },
      "pnpm 11 dlx": { stored: shared },
      "a project": { stored: "global/v2/frontend/node_modules" },
      "a pnpm project": {
        stored: `${project}/.pnpm/executor@${options.version}/node_modules`,
        linked: project,
      },
      "a pnpm project with .pnpm beside it": {
        stored: `project/.pnpm/executor@${options.version}/node_modules`,
        linked: project,
      },
      "a pnpm project with a shared store": { stored: shared, linked: project },
    }[options.started];
    const stored = path.join(root, layout.stored, "executor");
    yield* fs.makeDirectory(path.dirname(stored), { recursive: true });
    yield* fs.copy(path.join(checkout, "apps/cli/launcher"), stored);
    yield* fs.rename(path.join(stored, "npm-launcher.mjs"), path.join(stored, "bin.mjs"));
    yield* fs.writeFileString(
      path.join(stored, "package.json"),
      JSON.stringify({
        name: "executor",
        version: options.version,
        runtimes: { [`${process.platform}-${process.arch}`]: "0".repeat(64) },
      }),
    );
    const linked = path.join(root, layout.linked ?? layout.stored, "executor");
    if (linked !== stored) {
      yield* fs.makeDirectory(path.dirname(linked), { recursive: true });
      yield* fs.symlink(stored, linked);
    }
    const runtime = path.join(
      cli.directory,
      "../home/.executor/v2/launcher",
      options.version,
      "executor",
    );
    yield* fs.makeDirectory(path.dirname(runtime), { recursive: true });
    yield* fs.writeFileString(
      runtime,
      `#!/bin/sh\nexec node ${JSON.stringify(path.join(checkout, "apps/local/server/src/bin.ts"))} "$@"\n`,
      { mode: 0o755 },
    );
    const started = path.join(linked, "bin.mjs");
    const executable = path.join(root, "executor");
    yield* fs.writeFileString(
      executable,
      `#!/bin/sh\nshift\nexec node ${JSON.stringify(started)} "$@"\n`,
      { mode: 0o755 },
    );
    return executable;
  }).pipe(Effect.orDie, Effect.provide(NodeServices.layer));

export const launcherVersions = (cli: Pick<CliDriver, "directory">) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = path.join(cli.directory, "..", "home", ".executor", "v2", "launcher");
    return {
      keep: (version: string) =>
        fs.makeDirectory(path.join(root, version), { recursive: true }).pipe(Effect.orDie),
      kept: fs.readDirectory(root).pipe(
        Effect.map((names) => names.toSorted()),
        Effect.orDie,
      ),
    };
  }).pipe(Effect.provide(NodeServices.layer));

export const unansweredKeyStore = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "unanswered-store-" });
  const keyring = path.join(directory, "keyring.mjs");
  const preload = path.join(directory, "preload.mjs");
  yield* fs.writeFileString(keyring, unansweredKeyring);
  yield* fs.writeFileString(
    preload,
    `import { registerHooks } from "node:module";
registerHooks({
  resolve: (specifier, context, next) =>
    specifier === "@napi-rs/keyring"
      ? { url: ${JSON.stringify(pathToFileURL(keyring).href)}, shortCircuit: true }
      : next(specifier, context),
});
`,
  );
  return { NODE_OPTIONS: `--import ${pathToFileURL(preload).href}` };
}).pipe(Effect.orDie, Effect.provide(NodeServices.layer));

export const unansweredService = (options: {
  readonly busyUntil?: {
    readonly asker: string;
    readonly questions: number;
    readonly answers?: "starting";
  };
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* Effect.acquireRelease(
      fs.makeTempDirectory({ prefix: "unanswered-service-" }),
      (created) =>
        fs
          .remove(created, { recursive: true })
          .pipe(
            Effect.retry({ schedule: Schedule.spaced("100 millis"), times: 100 }),
            TestClock.withLive,
            Effect.orDie,
          ),
    );
    const data = path.join(directory, "data");
    const asked = path.join(directory, "asked");
    const silenced = path.join(directory, "silenced");
    const servers = path.join(directory, "servers");
    const preload = path.join(directory, "preload.mjs");
    for (const file of [asked, silenced, servers]) yield* fs.writeFileString(file, "");
    yield* fs.writeFileString(
      preload,
      `import { appendFileSync, readFileSync } from "node:fs";
import { ClientRequest, Server } from "node:http";
const files = ${JSON.stringify({ asked, silenced, servers, registration: path.join(data, "server.json") })};
const busyUntil = ${JSON.stringify(options.busyUntil ?? null)};
const lines = (file) => readFileSync(file, "utf8").split("\\n").filter(Boolean);
const note = (file, ...words) =>
  appendFileSync(file, [process.env.STARTED_BY, ...words].join(" ") + "\\n");
const question = (url) => url?.startsWith("/api/service?") === true;
const { emit } = Server.prototype;
const { end } = ClientRequest.prototype;
const pause = new Int32Array(new SharedArrayBuffer(4));
const busy = () =>
  busyUntil !== null &&
  registered() === process.pid &&
  lines(files.asked).filter((line) => line.split(" ")[0] === busyUntil.asker).length < busyUntil.questions;
const registered = () => {
  try {
    return JSON.parse(readFileSync(files.registration, "utf8")).pid;
  } catch {
    return "none";
  }
};
const answerStarting = (response) => {
  const { writeHead, end } = response;
  response.writeHead = () => response;
  response.end = (body) => {
    const text = JSON.stringify({ ...JSON.parse(String(body)), status: "starting" });
    writeHead.call(response, 503, { "content-type": "application/json" });
    return end.call(response, text);
  };
};
if (process.argv.includes("--service")) note(files.servers);
else
  ClientRequest.prototype.end = function (...args) {
    if (question(this.path)) note(files.asked, registered());
    return end.apply(this, args);
  };
Server.prototype.emit = function (event, request, ...rest) {
  if (event === "request" && question(request.url)) {
    if (lines(files.silenced).includes(String(process.pid))) return true;
    if (busyUntil?.answers === "starting") {
      if (busy()) answerStarting(rest[0]);
    } else for (let waits = 0; waits < 900 && busy(); waits += 1) Atomics.wait(pause, 0, 0, 100);
  }
  return emit.call(this, event, request, ...rest);
};
`,
    );
    const lines = (file: string) =>
      fs.readFileString(file).pipe(
        Effect.map((text) => text.split("\n").filter((line) => line !== "")),
        Effect.orDie,
      );
    const pid = fs.readFileString(path.join(data, "server.json")).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(ServiceRegistration))),
      Effect.map((found) => found.pid),
    );
    return {
      environment: (startedBy: string) => ({
        NODE_OPTIONS: `--import ${pathToFileURL(preload).href}`,
        EXECUTOR_DATA_DIR: data,
        EXECUTOR_KEY_STORAGE: "file",
        STARTED_BY: startedBy,
      }),
      pid: Effect.orDie(pid),
      registeredBy: (start: RunningCommand) =>
        Effect.raceFirst(
          pid.pipe(
            Effect.retry({ schedule: Schedule.spaced("50 millis"), times: 1_200 }),
            Effect.mapError(() => "was still running after a minute"),
            TestClock.withLive,
          ),
          start.result.pipe(
            Effect.match({
              onSuccess: ({ exitCode }) => `exited with code ${exitCode}`,
              onFailure: ({ detail }) => `ended: ${detail}`,
            }),
            Effect.tap(() =>
              start.stderrEnded.pipe(Effect.timeoutOption("5 seconds"), TestClock.withLive),
            ),
            Effect.flatMap((end) => pid.pipe(Effect.mapError(() => end))),
          ),
        ).pipe(
          Effect.catch((end) =>
            start.stderrSoFar.pipe(
              Effect.flatMap((text) =>
                Effect.fail(
                  failed("service start", `no server registered; the start ${end}\n${text}`),
                ),
              ),
            ),
          ),
        ),
      questions: lines(asked).pipe(
        Effect.map((found) =>
          found.map((line) => {
            const [asker, server] = line.split(" ");
            return { asker, server: Number(server) };
          }),
        ),
      ),
      startedBy: lines(servers),
      silence: (server: number) => fs.writeFileString(silenced, `${server}\n`).pipe(Effect.orDie),
    };
  }).pipe(Effect.orDie, Effect.provide(NodeServices.layer));

export const stoppedHelper = (options: {
  readonly exitCode: number;
  readonly prints: ReadonlyArray<string>;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "stopped-helper-" });
    const program = path.join(directory, "workerd");
    const module = path.join(directory, "workerd.mjs");
    const preload = path.join(directory, "preload.mjs");
    yield* fs.writeFileString(
      program,
      `#!/bin/sh\n${options.prints.map((line) => `echo '${line}' >&2\n`).join("")}exit ${options.exitCode}\n`,
      { mode: 0o755 },
    );
    yield* fs.writeFileString(
      module,
      `export default ${JSON.stringify(program)};
export const compatibilityDate = "2026-07-30";
export const version = "0.0.0";
`,
    );
    yield* fs.writeFileString(
      preload,
      `import { registerHooks } from "node:module";
registerHooks({
  resolve: (specifier, context, next) =>
    specifier === "workerd"
      ? { url: ${JSON.stringify(pathToFileURL(module).href)}, shortCircuit: true }
      : next(specifier, context),
});
`,
    );
    const data = path.join(directory, "data");
    const log = path.join(data, "diagnostics", "executor-local.jsonl");
    return {
      environment: {
        NODE_OPTIONS: `--import ${pathToFileURL(preload).href}`,
        EXECUTOR_DATA_DIR: data,
        EXECUTOR_KEY_STORAGE: "file",
      },
      log,
      logged: fs.readFileString(log).pipe(Effect.orDie),
    };
  }).pipe(Effect.orDie, Effect.provide(NodeServices.layer));
