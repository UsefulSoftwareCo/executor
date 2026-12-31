import { homedir } from "node:os";
import {
  compareReleaseVersions,
  newerRelease,
  releaseChannel,
  ReleaseVersion,
} from "@executor-js/utils/release-version";
import { earlierRelease } from "@executor-js/app-management/data-steps";
import { latestStorageVersion } from "@executor-js/sdk/core";
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import {
  Clock,
  Console,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Option,
  Path,
  Ref,
  Result,
  Schema,
  Stdio,
  Stream,
} from "effect";
import { Prompt } from "effect/cli";
import { HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { UpgradeFailed } from "../contracts/startup.ts";
import { opensData } from "./data-versions.ts";
import { discover, ensure, registered, stop } from "./service-client.ts";
import { serviceDirectory } from "./service-files.ts";
import {
  installVersion,
  linkedVersion,
  type StandaloneInstall,
  standaloneInstall,
  switchVersion,
  versionExecutable,
} from "./standalone-install.ts";
import {
  currentRelease,
  fetchReleases,
  type GlobalInstaller,
  brewFormula,
  installMethod,
  isOneShot,
  npmRegistry,
  realEntry,
} from "./update-notice.ts";

export interface UpgradeHost {
  readonly entry: string | undefined;
  readonly node: string | undefined;
  readonly executable: string;
  readonly platform: string;
  readonly arch: string;
}

export interface UpgradeOptions {
  readonly version: Option.Option<string>;
  readonly method: Option.Option<GlobalInstaller>;
  readonly yes: boolean;
  readonly rollback: boolean;
}

const installArgs = (method: GlobalInstaller, version: string): ReadonlyArray<string> => {
  const spec = `executor@${version}`;
  switch (method) {
    case "npm":
      return ["install", "-g", spec];
    case "pnpm":
      return ["add", "-g", spec];
    case "bun":
      return ["add", "-g", spec];
    case "yarn":
      return ["global", "add", spec];
  }
};
// external: npm and pnpm settings can make every install a global one.
const fetchArgs = (method: GlobalInstaller, version: string): ReadonlyArray<string> => {
  const spec = `executor@${version}`;
  switch (method) {
    case "npm":
      return ["install", "--global=false", "--location=project", "--ignore-scripts", spec];
    case "pnpm":
      return ["add", "--global=false", "--ignore-workspace", "--ignore-scripts", spec];
    case "bun":
    case "yarn":
      return ["add", "--ignore-scripts", spec];
  }
};
const installCommand = (method: GlobalInstaller, version: string) =>
  [method, ...installArgs(method, version)].join(" ");

const failed = (reason: UpgradeFailed["reason"], message: string) =>
  new UpgradeFailed({ reason, message });

const Release = Schema.Struct({
  version: Schema.String,
  engines: Schema.optional(Schema.Struct({ node: Schema.optional(Schema.String) })),
});

const fetchRelease = (version: string) =>
  Effect.gen(function* () {
    const registry = yield* npmRegistry;
    return yield* HttpClient.get(`${registry}/executor/${version}`).pipe(
      Effect.flatMap((response) =>
        response.status === 404
          ? Effect.succeed(undefined)
          : HttpClientResponse.filterStatusOk(response).pipe(
              Effect.flatMap((ok) => ok.json),
              Effect.flatMap(Schema.decodeUnknownEffect(Release)),
            ),
      ),
      Effect.timeout(Duration.seconds(10)),
      Effect.provide(NodeHttpClient.layerNodeHttp),
    );
  });

const numbers = (version: string) => version.split(".").map((part) => Number.parseInt(part, 10));

const meetsNode = (node: string, range: string) => {
  const match = /^>=\s*v?(\d+(?:\.\d+){0,2})$/u.exec(range.trim());
  if (match === null) return undefined;
  const minimum = numbers(match[1] ?? "");
  const current = numbers(node);
  for (const [index, part] of minimum.entries()) {
    const have = current[index] ?? 0;
    if (have !== part) return have > part;
  }
  return true;
};

const throughShell = (platform: string, command: string, args: ReadonlyArray<string>) =>
  platform === "win32"
    ? {
        command:
          process.env.ComSpec || `${process.env.SystemRoot || "C:\\Windows"}\\System32\\cmd.exe`,
        args: ["/d", "/s", "/c", [command, ...args].join(" ")],
      }
    : { command, args };

const runStreaming = (command: string, args: ReadonlyArray<string>, platform: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const stdio = yield* Stdio.Stdio;
      const captured = yield* Ref.make("");
      const decoder = new TextDecoder();
      const shell = throughShell(platform, command, args);
      const child = yield* spawner.spawn(
        ChildProcess.make(shell.command, shell.args, {
          extendEnv: true,
          stdin: "inherit",
          stdout: "inherit",
          stderr: "pipe",
        }),
      );
      const [code] = yield* Effect.all(
        [
          child.exitCode,
          child.stderr.pipe(
            Stream.tap((chunk) =>
              Ref.update(captured, (text) => text + decoder.decode(chunk, { stream: true })),
            ),
            Stream.run(stdio.stderr({ endOnDone: false })),
          ),
        ],
        { concurrency: "unbounded" },
      );
      return { code: Number(code), stderr: yield* Ref.get(captured) };
    }),
  );

type Installed = (args: ReadonlyArray<string>) => {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
};

const onPath =
  (platform: string): Installed =>
  (args) =>
    throughShell(platform, "executor", args);

const runInstalled = (
  installed: Installed,
  args: ReadonlyArray<string>,
  timeout: Duration.Input,
  env: Readonly<Record<string, string>> = {},
  cwd?: string,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const { command, args: argv } = installed(args);
      const child = yield* spawner.spawn(
        ChildProcess.make(command, argv, {
          extendEnv: true,
          env,
          stdout: "pipe",
          stderr: "pipe",
          ...(cwd === undefined ? {} : { cwd }),
        }),
      );
      const [code, stdout, stderr] = yield* Effect.all(
        [
          child.exitCode,
          child.stdout.pipe(Stream.decodeText(), Stream.mkString),
          child.stderr.pipe(Stream.decodeText(), Stream.mkString),
        ],
        { concurrency: "unbounded" },
      ).pipe(Effect.timeout(timeout));
      return { code: Number(code), stdout: stdout.trim(), stderr: stderr.trim() };
    }),
  );

const lastLines = (text: string, count: number) =>
  text.trimEnd().split("\n").slice(-count).join("\n");

const confirm = (
  message: string,
  initial: boolean,
  yes: boolean,
  whenNotInteractive: UpgradeFailed | undefined,
) =>
  Effect.gen(function* () {
    if (yes) return;
    const stdio = yield* Stdio.Stdio;
    const interactive = (yield* stdio.stdinIsTerminal) && (yield* stdio.stdoutIsTerminal);
    if (!interactive) {
      if (whenNotInteractive !== undefined) return yield* whenNotInteractive;
      return;
    }
    const accepted = yield* Prompt.Confirm({ message, initial }).pipe(
      Effect.orElseSucceed(() => false),
    );
    if (!accepted) return yield* failed("cancelled", "Upgrade cancelled. Nothing was changed.");
  });

const developmentVersion = "0.0.0-dev";

const restartNotice = (directory: string, target: string) =>
  Effect.gen(function* () {
    const service = yield* discover(directory);
    if (Option.isNone(service) || service.value.version === target) return;
    const running =
      service.value.version === developmentVersion
        ? "a development build"
        : `v${service.value.version}`;
    yield* Console.log(
      `The background Executor still runs ${running}. It switches to v${target} the next time you run \`executor\`, or now with \`executor service restart\`.`,
    );
  });

type Paused =
  | { readonly state: "none" }
  | { readonly state: "stopped" }
  | { readonly state: "running"; readonly pid: number; readonly message: string };

const pauseService = (directory: string) =>
  Effect.gen(function* () {
    const service = yield* registered(directory);
    if (Option.isNone(service) || service.value.version === developmentVersion)
      return { state: "none" } satisfies Paused;
    yield* Console.log(
      `Stopping the background Executor (v${service.value.version}) until the upgrade is done.`,
    );
    return yield* stop(directory).pipe(
      Effect.as<Paused>({ state: "stopped" }),
      Effect.catch((error) =>
        Effect.succeed<Paused>({
          state: "running",
          pid: service.value.pid,
          message: error.message,
        }),
      ),
    );
  });

const whilePaused = <A, E, R>(directory: string, paused: Paused, change: Effect.Effect<A, E, R>) =>
  paused.state !== "stopped"
    ? change
    : change.pipe(
        Effect.onExit((exit) =>
          Exit.isSuccess(exit)
            ? Effect.void
            : ensure(directory, { version: "ignore" }).pipe(
                Effect.asVoid,
                Effect.catch(() =>
                  Console.error(
                    "The background Executor stopped for the upgrade and could not start again. Start it with `executor service start`.",
                  ),
                ),
              ),
        ),
      );

const resumeService = (directory: string, paused: Paused, installed: Installed, version: string) =>
  Effect.gen(function* () {
    if (paused.state !== "stopped") return yield* restartNotice(directory, version);
    const environment = { EXECUTOR_DATA_DIR: directory };
    yield* Console.log(`Starting the background Executor on v${version}...`);
    const started = yield* runInstalled(
      installed,
      ["service", "start"],
      Duration.minutes(3),
      environment,
    ).pipe(Effect.result);
    const service = yield* discover(directory);
    if (Option.isSome(service))
      return service.value.version === version
        ? yield* Console.log(`Restarted the background Executor on v${version}.`)
        : yield* restartNotice(directory, version);
    const status = yield* runInstalled(
      installed,
      ["service", "status"],
      Duration.seconds(30),
      environment,
    ).pipe(Effect.result);
    if (Result.isSuccess(status) && status.success.code !== 0)
      return yield* Console.error(
        `v${version} predates the background Executor, so the one stopped for the upgrade was not started again. Run \`executor serve\`, or \`executor\` to also open the dashboard, and keep it running while your agents use Executor.`,
      );
    const output =
      Result.isSuccess(started) && started.success.code !== 0 && started.success.stderr !== ""
        ? `\n${lastLines(started.success.stderr, 20)}`
        : "";
    yield* Console.error(
      `The background Executor stopped for the upgrade and did not start again on v${version}.${output}\nStart it with \`executor service start\`.`,
    );
  });

const versionInstalled = (install: StandaloneInstall, version: string, platform: string) =>
  Effect.map(versionExecutable(install, version, platform), (command): Installed => (args) => ({
    command,
    args,
  }));

const refuseUnopenable = (directory: string, version: string, current: string, tryWith: string) =>
  Effect.gen(function* () {
    const running = yield* currentRelease;
    const opens = yield* opensData(directory, version, {
      release: Option.getOrElse(running, () => current),
      storage: latestStorageVersion,
    });
    switch (opens.answer) {
      case "yes":
        return;
      case "no":
        return yield* failed(
          "data-too-new",
          `Executor v${version} can't open your data in ${directory}: a newer version has updated it, and only ${opens.from === undefined ? "newer versions" : `v${opens.from} and later`} can open it. Nothing was changed. Stay on v${current}${opens.from === undefined || opens.from === current ? "" : `, or pick a version from v${opens.from} on: executor upgrade <version>`}. To go back to v${version}, you need a backup of that folder from before the update.`,
        );
      case "earlier-first":
        return yield* failed(
          "data-needs-earlier-release",
          `Executor v${version} would lose linked accounts in your data in ${directory}: a much older version last used it, and only v${earlierRelease} can bring it up to date. Nothing was changed. Run: executor upgrade ${earlierRelease} --yes`,
        );
      case "unknown":
        return yield* failed(
          "data-unknown",
          `Executor can't tell whether v${version} can open your data in ${directory}.${opens.from === undefined ? ` Nothing was changed. Another Executor may be using or starting on it: stop it with \`executor service stop\`, or quit Executor desktop, then run this command again. If it says the same with no Executor running, stay on v${current}.` : ` v${opens.from} and later can. Nothing was changed. To find out yourself, run \`executor service stop\`, then \`${tryWith} serve\`: a version that can't open the data stops and leaves it as it is. If it starts, install v${version} again to keep using it.`}`,
        );
    }
  });

const switchPaused = (
  directory: string,
  install: StandaloneInstall,
  version: string,
  platform: string,
) =>
  Effect.gen(function* () {
    const paused = yield* pauseService(directory);
    if (paused.state === "running") yield* Console.error(paused.message);
    yield* whilePaused(
      directory,
      paused,
      Effect.gen(function* () {
        const running = yield* registered(directory);
        yield* switchVersion(
          install,
          version,
          platform,
          Option.toArray(Option.map(running, (service) => service.version)),
        );
      }),
    );
    return paused;
  });

const unchangedInstall = (current: string) =>
  `Nothing was changed: Executor v${current} is still installed, and a running background Executor keeps running.`;

const laterThanAll = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const changed = yield* Effect.forEach(yield* fs.readDirectory(directory), (name) =>
      fs
        .stat(path.join(directory, name))
        .pipe(Effect.map(({ mtime }) => Option.getOrElse(mtime, () => new Date(0)).getTime())),
    );
    return new Date(Math.max(yield* Clock.currentTimeMillis, ...changed) + 1000);
  });

const downloadThroughLauncher = (
  directory: string,
  method: GlobalInstaller,
  target: string,
  current: string,
  host: UpgradeHost,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const unchanged = unchangedInstall(current);
      const running = yield* registered(directory);
      const versions = path.join(homedir(), ".executor", "v2", "launcher");
      const needed = yield* Effect.filter(
        new Set([current, ...Option.toArray(Option.map(running, (service) => service.version))]),
        (version) =>
          fs.exists(path.join(versions, version)).pipe(Effect.orElseSucceed(() => false)),
      );
      const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "executor-upgrade-" });
      yield* fs.writeFileString(
        path.join(scratch, "package.json"),
        `${JSON.stringify({ private: true })}\n`,
      );
      const outputOf = (ran: { readonly stdout: string; readonly stderr: string }) =>
        lastLines(ran.stderr === "" ? ran.stdout : ran.stderr, 40);
      const fetched = yield* runInstalled(
        (args) => throughShell(host.platform, method, args),
        fetchArgs(method, target),
        Duration.minutes(15),
        {},
        scratch,
      ).pipe(
        Effect.mapError(() =>
          failed(
            "install-failed",
            `${method} could not be started. Check that it is installed and on your PATH, or choose another with --method. ${unchanged}`,
          ),
        ),
      );
      if (fetched.code !== 0)
        return yield* failed(
          "download-failed",
          `${method} could not download executor@${target} (code ${fetched.code}):\n${outputOf(fetched)}\n${unchanged}`,
        );
      // external: launchers from before EXECUTOR_LAUNCHER_KEEP keep one other version, the most recently changed.
      const launcher = yield* fs
        .readFileString(path.join(scratch, "node_modules", "executor", "bin.mjs"))
        .pipe(Effect.orElseSucceed(() => ""));
      if (!launcher.includes("EXECUTOR_LAUNCHER_KEEP")) {
        if (needed.length > 1)
          return yield* failed(
            "service-running",
            `Installing Executor v${target} would remove a version that the background Executor still runs. Run \`executor service restart\` to move it to v${current}, then try again. ${unchanged}`,
          );
        yield* Effect.forEach(needed, (version) =>
          laterThanAll(versions).pipe(
            Effect.flatMap((time) => fs.utimes(path.join(versions, version), time, time)),
            Effect.mapError(() =>
              failed(
                "download-failed",
                `Executor could not make sure that v${version} stays in ${versions}. ${unchanged}`,
              ),
            ),
          ),
        );
      }
      const started = yield* runInstalled(
        (args) => throughShell(host.platform, "node", args),
        [`node_modules/executor/bin.mjs`, "--version"],
        Duration.minutes(15),
        {
          EXECUTOR_MAJOR: "2",
          EXECUTOR_LAUNCHER_KEEP: [current, ...needed].join(","),
        },
        scratch,
      ).pipe(
        Effect.mapError(() =>
          failed(
            "download-failed",
            `Executor v${target} could not be downloaded and started within 15 minutes. ${unchanged}`,
          ),
        ),
      );
      if (started.code !== 0 || started.stdout !== `executor v${target}`)
        return yield* failed(
          "download-failed",
          `Executor v${target} could not be downloaded and started:\n${outputOf(started)}\n${unchanged}`,
        );
    }),
  ).pipe(
    Effect.onInterrupt(() =>
      Console.error(`The download was stopped. ${unchangedInstall(current)}`),
    ),
  );

const rollback = (options: UpgradeOptions, host: UpgradeHost) =>
  Effect.gen(function* () {
    const install = yield* standaloneInstall(host.executable, host.platform);
    if (Option.isNone(install))
      return yield* failed(
        "not-standalone",
        "Only an install from the Executor install script keeps a previous version to roll back to. Install the version you want with the package manager you used, such as: npm install -g executor@<version>. Nothing was changed.",
      );
    const previous = yield* linkedVersion(install.value.root, "previous");
    if (Option.isNone(previous))
      return yield* failed(
        "no-previous-version",
        `${install.value.root} has no previous version to roll back to. Nothing was changed.`,
      );
    const current = Option.getOrElse(
      yield* linkedVersion(install.value.root, "current"),
      () => install.value.version,
    );
    const directory = yield* serviceDirectory;
    const tryWith = yield* versionExecutable(install.value, previous.value, host.platform);
    const refuse =
      compareReleaseVersions(previous.value, current) < 0
        ? refuseUnopenable(directory, previous.value, current, tryWith)
        : Effect.void;
    yield* refuse;
    yield* confirm(
      `Switch Executor from v${current} back to v${previous.value}?`,
      true,
      options.yes,
      undefined,
    );
    if (!options.yes) yield* refuse;
    const paused = yield* switchPaused(directory, install.value, previous.value, host.platform);
    yield* Console.log(
      `Switched Executor from v${current} back to v${previous.value}. Run executor upgrade --rollback again to return to v${current}.`,
    );
    yield* resumeService(
      directory,
      paused,
      yield* versionInstalled(install.value, previous.value, host.platform),
      previous.value,
    );
  });

const releaseNames = { beta: "beta", next: "preview", latest: "stable" } as const;

export const upgrade = (options: UpgradeOptions, host: UpgradeHost) =>
  Effect.gen(function* () {
    if (options.rollback) return yield* rollback(options, host);
    const path = yield* Path.Path;
    const current = yield* currentRelease;
    const detected = yield* installMethod(host.entry);
    const method = Option.isSome(options.method) ? options.method.value : detected;
    if (method === "brew") {
      yield* Console.log(
        `This Executor was installed with Homebrew, which keeps it up to date. Run: brew upgrade ${yield* brewFormula(host.entry)}`,
      );
      return;
    }
    const given = Option.getOrUndefined(options.version);
    const requested =
      given === undefined
        ? undefined
        : yield* Schema.decodeUnknownEffect(ReleaseVersion)(given.replace(/^v/u, "")).pipe(
            Effect.mapError(() =>
              failed(
                "invalid-version",
                `${given} is not an Executor release version, such as 2.0.0-beta.16. Nothing was changed.`,
              ),
            ),
          );

    if (isOneShot(method)) {
      const spec = requested ?? (Option.isSome(current) ? releaseChannel(current.value) : "beta");
      yield* Console.log(
        `This Executor runs through ${method}, which fetches the release each time, so there is nothing to upgrade. Run the release with: ${method} executor@${spec}`,
      );
      return;
    }
    if (Option.isNone(current))
      return yield* failed(
        "development-build",
        "This is a development build of Executor without a release version, so it cannot upgrade itself. Install a release with: npm install -g executor@beta",
      );

    const registry = yield* npmRegistry;
    const unavailable = (what: string) =>
      failed(
        "registry-unavailable",
        `Executor could not read ${what} from ${registry}. Check your connection or EXECUTOR_NPM_REGISTRY, then try again. Nothing was changed.`,
      );
    const target =
      requested ??
      newerRelease(
        current.value,
        yield* fetchReleases(Duration.seconds(10)).pipe(
          Effect.mapError(() => unavailable("the newest release")),
        ),
      );
    if (target === undefined) {
      yield* Console.log(
        `Executor v${current.value} is already the newest ${releaseNames[releaseChannel(current.value)]} release.`,
      );
      return;
    }
    if (target === current.value) {
      yield* Console.log(`Executor v${current.value} is already installed.`);
      return;
    }

    const directory = yield* serviceDirectory;
    const refuse =
      compareReleaseVersions(target, current.value) < 0
        ? refuseUnopenable(directory, target, current.value, `npx executor@${target}`)
        : Effect.void;
    yield* refuse;

    const release = yield* fetchRelease(target).pipe(
      Effect.mapError(() => unavailable(`release v${target}`)),
    );
    if (release === undefined)
      return yield* failed(
        "unknown-release",
        `${registry} has no Executor release v${target}. Nothing was changed.`,
      );

    const range = release.engines?.node;
    if (method !== "standalone" && host.node !== undefined && range !== undefined) {
      const meets = meetsNode(host.node, range);
      if (meets === undefined)
        return yield* failed(
          "node-too-old",
          `Executor v${target} requires Node.js ${range}, which executor upgrade cannot check. Check that Node.js v${host.node} meets it, then install the release yourself. Nothing was changed.`,
        );
      if (!meets)
        return yield* failed(
          "node-too-old",
          `Executor v${target} requires Node.js ${range}, and this is Node.js v${host.node}. Upgrade Node.js, then run executor upgrade again. Nothing was changed.`,
        );
    }

    if (method === "standalone") {
      const install = yield* standaloneInstall(host.executable, host.platform);
      if (Option.isNone(install))
        return yield* failed(
          "not-standalone",
          `${host.executable} is not in an install script's versions directory, so executor upgrade cannot replace it. Reinstall with the Executor install script, or with npm: npm install -g executor@${target}. Nothing was changed.`,
        );
      if (compareReleaseVersions(target, current.value) < 0)
        yield* confirm(
          `Downgrade Executor from v${current.value} to v${target}?`,
          false,
          options.yes,
          failed(
            "downgrade-unconfirmed",
            `v${target} is older than the installed v${current.value}. To downgrade, run: executor upgrade ${target} --yes. Nothing was changed.`,
          ),
        );
      else
        yield* confirm(
          `Upgrade Executor from v${current.value} to v${target}?`,
          true,
          options.yes,
          undefined,
        );
      yield* Console.log(
        `Downloading Executor v${target} for ${host.platform}/${host.arch} into ${install.value.root}`,
      );
      yield* installVersion(install.value, target, host.platform, host.arch);
      yield* refuse;
      const paused = yield* switchPaused(directory, install.value, target, host.platform);
      yield* Console.log(
        `Upgraded Executor from v${current.value} to v${target}. v${current.value} stays installed. To switch back, run executor upgrade --rollback: that works as long as v${current.value} can open your data.`,
      );
      yield* resumeService(
        directory,
        paused,
        yield* versionInstalled(install.value, target, host.platform),
        target,
      );
      return;
    }

    if (method === "unknown")
      return yield* failed(
        "unknown-install",
        [
          `Executor could not tell which package manager installed it${host.entry === undefined ? "" : ` (${path.dirname(yield* realEntry(host.entry))})`}, so it did not install anything.`,
          `Install v${target} with the one you used:`,
          ...(["npm", "pnpm", "bun", "yarn"] as const).map(
            (installer) => `  ${installCommand(installer, target)}`,
          ),
          "Or run: executor upgrade --method <npm|pnpm|bun|yarn>",
        ].join("\n"),
      );

    const command = installCommand(method, target);
    if (compareReleaseVersions(target, current.value) < 0)
      yield* confirm(
        `Downgrade Executor from v${current.value} to v${target} with ${method}?`,
        false,
        options.yes,
        failed(
          "downgrade-unconfirmed",
          `v${target} is older than the installed v${current.value}. To downgrade, run: executor upgrade ${target} --yes. Nothing was changed.`,
        ),
      );
    else
      yield* confirm(
        `Upgrade Executor from v${current.value} to v${target} with ${method}?`,
        true,
        options.yes,
        undefined,
      );

    yield* Console.log(`Downloading Executor v${target} for ${host.platform}/${host.arch}`);
    yield* downloadThroughLauncher(directory, method, target, current.value, host);
    yield* refuse;
    yield* Console.log(`Upgrading Executor v${current.value} to v${target}: ${command}`);
    const installed = yield* runStreaming(method, installArgs(method, target), host.platform).pipe(
      Effect.mapError(() =>
        failed(
          "install-failed",
          `${method} could not be started. Check that it is installed and on your PATH, or choose another with --method. Nothing was changed.`,
        ),
      ),
    );
    if (installed.code !== 0)
      return yield* failed(
        "install-failed",
        [
          `${method} exited with code ${installed.code} and did not install Executor v${target}.`,
          ...(installed.stderr.trim() === ""
            ? []
            : [`${method} reported:`, lastLines(installed.stderr, 40)]),
          `Fix the problem it reports, then run executor upgrade again, or run: ${command}`,
        ].join("\n"),
      );

    const verify = (detail: string) =>
      failed(
        "verify-failed",
        `${method} installed Executor v${target}, but ${detail} Run \`${host.platform === "win32" ? "where.exe executor" : "type -a executor"}\` to see which executable your shell starts, or reinstall with: ${command}`,
      );
    const check = yield* runInstalled(
      onPath(host.platform),
      ["--version"],
      Duration.minutes(15),
    ).pipe(Effect.result);
    if (Result.isFailure(check)) return yield* verify("`executor --version` could not be started.");
    if (check.success.code !== 0)
      return yield* verify(
        `\`executor --version\` failed with code ${check.success.code}${check.success.stderr === "" ? "." : `:\n${lastLines(check.success.stderr, 20)}\n`}`,
      );
    if (check.success.stdout !== `executor v${target}`)
      return yield* verify(
        `\`executor --version\` printed "${check.success.stdout}". Another installation may come first on your PATH.`,
      );
    const paused = yield* pauseService(directory);
    if (paused.state === "running") yield* Console.error(paused.message);
    yield* Console.log(`Upgraded Executor from v${current.value} to v${target}.`);
    yield* resumeService(directory, paused, onPath(host.platform), target);
  });
