import { registryProxy } from "./registry-proxy.ts";
import {
  Clock,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Ref,
  Schedule,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { inflateRawSync } from "node:zlib";
import {
  PAGE_LIMITS,
  PageBuildFailed,
  PageBuilder,
  describeBuiltPage,
  noPageBuilder,
  noPageBuilderBecause,
  PAGE_NOT_BUILT_ON_WINDOWS,
  type PageSource,
} from "./page-build.ts";
import {
  collectOutput,
  hasLockfile,
  injectAppsPackage,
  keptOutput,
  outputTail,
  registryOnlyProblem,
  sourceProblem,
  viteOf,
  writeSource,
} from "./page-build-steps.ts";
import { LINUX_SANDBOX_LAUNCHER } from "./page-build-sandbox-launcher.ts";
import { DARWIN_SANDBOX_SWEEP } from "./page-build-sandbox-sweep.ts";

export interface SandboxedPageBuildOptions {
  readonly directory: string;
  readonly registry?: string | undefined;
  readonly appsPackage?: Readonly<Record<string, string>> | undefined;
  readonly installTimeout?: Duration.Input | undefined;
  readonly installBytes?: number | undefined;
  readonly buildTimeout?: Duration.Input | undefined;
  readonly memoryBytes?: number | undefined;
  readonly processes?: number | undefined;
  readonly downloadBun?: boolean | undefined;
  readonly sweepSelfTestForTest?: "refuse" | undefined;
  readonly buildsAsDeployer?: boolean | undefined;
}

export const SANDBOX_LIMITS = {
  install: "3 minutes",
  installBytes: 1024 ** 3,
  installFiles: 100_000,
  build: "3 minutes",
  memoryBytes: 2 * 1024 ** 3,
  processes: 256,
} as const;

const PINNED_BUN = {
  version: "1.4.4",
  sha256: {
    "linux-x64": "bf8ccbfb2b0b80159e0f9a6d15c55317add8077534dbc6130a3edb52fccb395c",
    "linux-aarch64": "baa6bb36f51d6e58561e02bbea825038a9df454f673d6d776e8bbf86f8c7850e",
    "darwin-x64": "50a3491f73abc2fe81673171a85762d3bc2cc1680ccecadd983de99adf77977e",
    "darwin-aarch64": "c240d7f0ccb90c263a849fcdb09b7ee62630d921348ed6aafda86b9d577bc510",
  } as Record<string, string>,
};

type Platform = "linux" | "darwin";

const KILLED = -9;

const DISK_CHECK = "500 millis";
const MEASURE_TRIES = 20;

const cutShortByChange = (output: string) =>
  output
    .split("\n")
    .some((line) =>
      /(?:fts_read failed|failed to read file names).*No such file or directory$/u.test(line),
    );

const countedEntries = (listed: string) => {
  let entries = 0;
  for (let at = listed.indexOf("\0"); at !== -1; at = listed.indexOf("\0", at + 1)) entries += 1;
  return entries;
};

interface DiskBudget {
  readonly stage: "install" | "build";
  readonly output?: string | undefined;
  readonly kilobytes: number;
  readonly files: number;
  readonly limitBytes: number;
  readonly limitFiles: number;
}

const size = (bytes: number) =>
  bytes >= 1_000_000_000 ? `${bytes / 1_000_000_000} GB` : `${bytes / 1_000_000} MB`;

interface Policy {
  readonly read: ReadonlyArray<string>;
  readonly write: ReadonlyArray<string>;
  readonly tcpConnect: ReadonlyArray<number>;
  readonly sockets: "none" | "internet";
  readonly env: Readonly<Record<string, string>>;
  readonly cwd: string;
  readonly inline?: { readonly cwd: string } | undefined;
  readonly procFiles?: ReadonlyArray<string> | undefined;
}

const sbString = (value: string) => JSON.stringify(value);

const darwinProfile = (policy: Policy) =>
  [
    "(version 1)",
    "(deny default)",
    '(import "bsd.sb")',
    "(allow process-fork)",
    `(allow process-exec ${[...policy.read].map((path) => `(subpath ${sbString(path)})`).join(" ")})`,
    "(allow signal (target self))",
    "(allow process-info* (target self))",
    "(allow sysctl-read)",
    "(allow file-read-metadata)",
    `(allow file-read* ${[...policy.read, ...policy.write].map((path) => `(subpath ${sbString(path)})`).join(" ")})`,
    `(allow file-write* ${policy.write.map((path) => `(subpath ${sbString(path)})`).join(" ")} (literal "/dev/null"))`,
    '(allow file-ioctl (literal "/dev/null"))',
    ...(policy.sockets === "internet"
      ? [
          ...policy.tcpConnect.map(
            (port) => `(allow network-outbound (remote tcp ${sbString(`localhost:${port}`)}))`,
          ),
          "(allow system-socket)",
        ]
      : []),
  ].join("\n");

export const sandboxedPageBuilder = (
  options: SandboxedPageBuildOptions,
): Layer.Layer<
  PageBuilder,
  never,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const capture = (command: string, args: ReadonlyArray<string>, env: Record<string, string>) =>
        Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* spawner.spawn(
              ChildProcess.make(command, [...args], { env, extendEnv: false }),
            );
            const output = yield* handle.all.pipe(Stream.decodeText(), Stream.mkString);
            return { exitCode: Number(yield* handle.exitCode), output };
          }),
        ).pipe(Effect.timeout("20 seconds"), Effect.option);

      const unavailable = (reason: string) =>
        Effect.logWarning("App pages are not built here", { reason }).pipe(
          Effect.as(noPageBuilder),
        );

      const platform: Platform | undefined =
        process.platform === "linux" || process.platform === "darwin"
          ? process.platform
          : undefined;
      if (process.platform === "win32")
        return yield* Effect.logInfo("App pages are not built on Windows").pipe(
          Effect.as(noPageBuilderBecause(PAGE_NOT_BUILT_ON_WINDOWS)),
        );
      if (platform === undefined)
        return yield* unavailable(`no page-build sandbox for ${process.platform} yet`);

      const base = path.resolve(options.directory);
      const scratch = path.join(base, "scratch");
      yield* fs.makeDirectory(scratch, { recursive: true });

      const onPath = (name: string) =>
        Effect.gen(function* () {
          for (const directory of (process.env.PATH ?? "").split(":")) {
            if (directory === "") continue;
            const candidate = path.join(directory, name);
            const info = yield* Effect.option(fs.stat(candidate));
            if (Option.isSome(info) && info.value.type === "File")
              return Option.some(yield* fs.realPath(candidate));
          }
          return Option.none<string>();
        });

      const pinnedBun = Effect.gen(function* () {
        const arch = process.arch === "arm64" ? "aarch64" : process.arch === "x64" ? "x64" : "";
        const target = `${platform}-${arch}`;
        const digest = PINNED_BUN.sha256[target];
        if (digest === undefined) return Option.none<string>();
        const installed = path.join(base, `bun-${PINNED_BUN.version}`, "bun");
        if (yield* fs.exists(installed)) return Option.some(installed);
        const url = `https://github.com/oven-sh/bun/releases/download/bun-v${PINNED_BUN.version}/bun-${target}.zip`;
        const archive = yield* HttpClient.get(url).pipe(
          Effect.flatMap(HttpClientResponse.filterStatusOk),
          Effect.flatMap((response) => response.arrayBuffer),
          Effect.map((bytes) => new Uint8Array(bytes)),
          Effect.provide(FetchHttpClient.layer),
        );
        if (createHash("sha256").update(archive).digest("hex") !== digest)
          return yield* Effect.fail(new Error(`${url} does not match its pinned digest`));
        const executable = unzipOne(archive, `bun-${target}/bun`);
        if (executable === undefined)
          return yield* Effect.fail(new Error(`${url} has no bun-${target}/bun`));
        yield* fs.makeDirectory(path.dirname(installed), { recursive: true });
        const partial = `${installed}.partial`;
        yield* fs.writeFile(partial, executable);
        yield* fs.chmod(partial, 0o755);
        yield* fs.rename(partial, installed);
        return Option.some(installed);
      }).pipe(
        Effect.tapError((error) =>
          Effect.logWarning("The pinned Bun could not be fetched", { error: String(error) }),
        ),
        Effect.orElseSucceed(() => Option.none<string>()),
      );

      const pathBun = yield* onPath("bun");
      const bun = Option.isSome(pathBun)
        ? pathBun
        : options.downloadBun === true
          ? yield* pinnedBun
          : Option.none<string>();
      if (Option.isNone(bun))
        return yield* unavailable(
          options.downloadBun === true
            ? "no bun on the path, and the pinned one could not be fetched"
            : "no bun on the path; install Bun (https://bun.sh) for Executor to build app pages",
        );
      const bunDirectory = path.dirname(bun.value);

      const launcher = path.join(base, "launcher.mjs");
      const systemdRun = platform === "linux" ? yield* onPath("systemd-run") : Option.none();
      const systemctl =
        platform === "linux" && Option.isSome(systemdRun)
          ? path.join(path.dirname(systemdRun.value), "systemctl")
          : undefined;
      let landlockAbi = 0;
      if (platform === "linux") {
        yield* fs.writeFileString(launcher, LINUX_SANDBOX_LAUNCHER);
        if (Option.isNone(systemdRun))
          return yield* unavailable(
            "systemd-run is not on the path, so no memory limit can be set",
          );
        if (systemctl === undefined || !(yield* fs.exists(systemctl)))
          return yield* unavailable(
            "systemctl is not beside systemd-run, so a build cannot be stopped as a whole",
          );
        const probe = yield* capture(
          systemdRun.value,
          ["--user", "--scope", "-q", "--collect", "--", bun.value, launcher, "--probe"],
          scopeEnv(),
        );
        if (Option.isNone(probe)) return yield* unavailable("the sandbox probe did not answer");
        const abi = /landlock (-?\d+)/u.exec(probe.value.output)?.[1];
        if (abi === undefined)
          return yield* unavailable(
            `the user's systemd scope could not be started: ${probe.value.output.trim() || `exit ${probe.value.exitCode}`}`,
          );
        if (Number(abi) < 4)
          return yield* unavailable(`Landlock ABI 4 or later is needed; this kernel has ${abi}`);
        landlockAbi = Number(abi);
        if (landlockAbi < 6 && options.buildsAsDeployer === true)
          yield* Effect.logWarning(
            "This machine's Linux kernel is older than 6.12: a page build with its own Vite config runs as your user and can signal your other processes",
            { landlockAbi },
          );
      } else {
        const probe = yield* capture(
          "/usr/bin/sandbox-exec",
          ["-p", "(version 1)(allow default)", "/usr/bin/true"],
          { PATH: "/usr/bin:/bin" },
        );
        if (Option.isNone(probe) || probe.value.exitCode !== 0)
          return yield* unavailable("sandbox-exec is not usable");
      }

      const systemFiles = yield* Effect.forEach(
        ["/etc/resolv.conf", "/etc/hosts", "/etc/nsswitch.conf", "/etc/localtime"],
        (file) =>
          fs.exists(file).pipe(
            Effect.flatMap((exists) =>
              exists
                ? fs.realPath(file).pipe(
                    Effect.map((real) => (real === file ? [file] : [file, real])),
                    Effect.orElseSucceed(() => [file]),
                  )
                : Effect.succeed([]),
            ),
            Effect.orElseSucceed(() => []),
          ),
      ).pipe(Effect.map((found) => [...new Set(found.flat())]));
      const systemRead =
        platform === "linux"
          ? [
              "/usr",
              "/lib",
              "/lib64",
              "/bin",
              "/sbin",
              ...systemFiles,
              "/dev/urandom",
              "/dev/random",
              bun.value,
              launcher,
            ]
          : [
              "/usr",
              "/bin",
              "/System",
              "/Library/Apple",
              "/private/etc",
              "/private/var/db/timezone",
              "/dev",
              bunDirectory,
            ];
      const sweepFile = path.join(base, "sweep.mjs");
      const sweepEnv = { PATH: "/usr/bin:/bin", HOME: homedir() };
      const sweepReply = (answered: Option.Option<{ readonly output: string }>) =>
        Option.flatMap(answered, ({ output }) =>
          Option.liftThrowable(
            () =>
              JSON.parse(output.trim().split("\n").at(-1) ?? "") as {
                readonly ok?: boolean;
                readonly reason?: string;
                readonly killed?: ReadonlyArray<number>;
                readonly left?: ReadonlyArray<number>;
                readonly processes?: ReadonlyArray<{ readonly pid: number; readonly rss: number }>;
              },
          )(),
        );
      const sweepRefused =
        platform !== "darwin"
          ? undefined
          : yield* Effect.gen(function* () {
              yield* fs.writeFileString(sweepFile, DARWIN_SANDBOX_SWEEP);
              const real = yield* fs.realPath(scratch);
              const tested = yield* capture(
                bun.value,
                [
                  sweepFile,
                  "self-test",
                  String(process.pid),
                  path.join(real, "self-test-inside"),
                  path.join(real, "self-test-beside"),
                  homedir(),
                ],
                sweepEnv,
              );
              const reply = sweepReply(tested);
              if (
                options.sweepSelfTestForTest === undefined &&
                Option.isSome(reply) &&
                reply.value.ok === true
              )
                return undefined;
              const reason =
                options.sweepSelfTestForTest === "refuse"
                  ? "the sandbox check's self-test was refused for a test"
                  : Option.match(reply, {
                      onNone: () =>
                        Option.match(tested, {
                          onNone: () => "the sandbox check's self-test did not answer",
                          onSome: ({ output }) =>
                            `the sandbox check's self-test failed: ${outputTail(output)}`,
                        }),
                      onSome: ({ reason }) => reason ?? "the sandbox check's self-test failed",
                    });
              yield* Effect.logWarning(
                "Processes that leave a page build's process group are not stopped on this Mac",
                { reason },
              );
              return reason;
            });
      const unscopedWarning =
        platform === "linux" && landlockAbi < 6 && options.buildsAsDeployer === true
          ? "This machine's Linux kernel is older than 6.12, so a page build cannot be kept from signalling your processes: it runs as your user and can send signals to your other processes, though it cannot read your files, reach your sockets or leave its directory."
          : undefined;
      const sweeping = platform === "darwin" && sweepRefused === undefined;
      const unsweptWarning =
        sweepRefused === undefined
          ? undefined
          : `Processes that leave a page build's process group are not stopped on this Mac (${sweepRefused}). A process the build starts in a process group of its own can go on running after the build ends, outside the build's memory and time limits, though still inside the sandbox that limits what it may read, write and reach.`;

      const sweep = (stage: "install" | "build", root: string) =>
        capture(
          bun.value,
          [sweepFile, "sweep", String(process.pid), root, path.join(root, "tmp"), homedir()],
          sweepEnv,
        ).pipe(
          Effect.flatMap((answered) => {
            const reply = Option.getOrUndefined(sweepReply(answered));
            if (reply?.ok !== true)
              return Effect.fail(
                new PageBuildFailed({
                  stage,
                  message: `The page's ${stage} could not be checked for processes it left running${reply?.reason === undefined ? "" : `: ${reply.reason}`}.`,
                }),
              );
            const left = reply.left ?? [];
            if (left.length > 0)
              return Effect.fail(
                new PageBuildFailed({
                  stage,
                  message: `The page's ${stage} left a process that could not be stopped (pid ${left.join(", ")}).`,
                }),
              );
            return (reply.killed ?? []).length === 0
              ? Effect.void
              : Effect.logInfo("Processes a page build left running were stopped", {
                  stage,
                  pids: reply.killed,
                });
          }),
        );

      const memoryBytes = options.memoryBytes ?? SANDBOX_LIMITS.memoryBytes;
      const installBytes = options.installBytes ?? SANDBOX_LIMITS.installBytes;
      const processes = options.processes ?? SANDBOX_LIMITS.processes;

      const run = (
        stage: "install" | "build",
        root: string,
        policy: Policy,
        command: ReadonlyArray<string>,
        timeout: Duration.Input,
        disk?: DiskBudget,
      ) => {
        const unit = `executor-page-${stage}-${path.basename(root)}.scope`;
        return Effect.scoped(
          Effect.gen(function* () {
            const seconds = Math.ceil(Duration.toSeconds(Duration.fromInputUnsafe(timeout)));
            const policyFile = path.join(root, `${stage}-policy`);
            let spawned: ChildProcess.Command;
            if (platform === "linux") {
              yield* fs.writeFileString(
                policyFile,
                JSON.stringify({ ...policy, write: [...policy.write, "/dev/null"] }),
              );
              spawned = ChildProcess.make(
                Option.getOrThrow(systemdRun),
                [
                  "--user",
                  "--scope",
                  "-q",
                  "--collect",
                  `--unit=${unit}`,
                  "-p",
                  `MemoryMax=${memoryBytes}`,
                  "-p",
                  "MemorySwapMax=0",
                  "-p",
                  `TasksMax=${processes}`,
                  "-p",
                  `RuntimeMaxSec=${seconds}`,
                  "-p",
                  "KillSignal=SIGKILL",
                  "--",
                  bun.value,
                  launcher,
                  policyFile,
                  "--",
                  ...(policy.inline === undefined ? [bun.value, ...command] : command),
                ],
                { cwd: policy.cwd, env: { ...scopeEnv(), ...policy.env }, extendEnv: false },
              );
            } else {
              yield* fs.writeFileString(policyFile, darwinProfile(policy));
              spawned = ChildProcess.make(
                "/usr/bin/sandbox-exec",
                ["-f", policyFile, bun.value, ...command],
                {
                  cwd: policy.inline?.cwd ?? policy.cwd,
                  env: { ...policy.env },
                  extendEnv: false,
                  killSignal: "SIGKILL",
                },
              );
            }
            const handle = yield* spawner.spawn(spawned);
            const watched =
              platform === "darwin"
                ? Effect.forkScoped(
                    overMemory(Number(handle.pid), memoryBytes, root).pipe(
                      Effect.repeat({
                        schedule: Schedule.spaced("500 millis"),
                        until: (over) => over,
                      }),
                      Effect.andThen(handle.kill({ killSignal: "SIGKILL" })),
                      Effect.andThen(sweeping ? sweep(stage, root) : Effect.void),
                      Effect.ignore,
                    ),
                  )
                : Effect.void;
            yield* watched;
            const overDisk = yield* Ref.make(Option.none<string>());
            if (disk !== undefined)
              yield* Effect.forkScoped(
                diskProblem(root, disk).pipe(
                  Effect.repeat({
                    schedule: Schedule.spaced(DISK_CHECK),
                    until: Option.isSome,
                  }),
                  Effect.tap((problem) => Ref.set(overDisk, problem)),
                  Effect.andThen(
                    systemctl === undefined
                      ? Effect.void
                      : capture(
                          systemctl,
                          ["--user", "kill", "--signal=SIGKILL", unit],
                          scopeEnv(),
                        ),
                  ),
                  Effect.andThen(handle.kill({ killSignal: "SIGKILL" })),
                  Effect.andThen(sweeping ? sweep(stage, root) : Effect.void),
                  Effect.ignore,
                ),
              );
            const output = yield* keptOutput(handle.all, stage);
            const exitCode = yield* handle.exitCode.pipe(
              Effect.map(Number),
              Effect.orElseSucceed(() => KILLED),
            );
            const seen = yield* Ref.get(overDisk);
            return {
              exitCode,
              output,
              overDisk:
                disk === undefined || Option.isSome(seen) ? seen : yield* diskProblem(root, disk),
            };
          }),
        ).pipe(
          Effect.timeoutOrElse({
            duration: timeout,
            orElse: () =>
              (systemctl === undefined
                ? Effect.void
                : capture(systemctl, ["--user", "kill", "--signal=SIGKILL", unit], scopeEnv())
              ).pipe(
                Effect.ignore,
                Effect.andThen(
                  Effect.fail(
                    new PageBuildFailed({
                      stage,
                      message: `The page's ${stage} took longer than ${Duration.format(Duration.fromInputUnsafe(timeout))}.`,
                    }),
                  ),
                ),
              ),
          }),
          Effect.ensuring(
            systemctl === undefined
              ? Effect.void
              : capture(systemctl, ["--user", "kill", "--signal=SIGKILL", unit], scopeEnv()).pipe(
                  Effect.ignore,
                ),
          ),
          Effect.catchTag("PlatformError", (error) =>
            Effect.fail(new PageBuildFailed({ stage, message: error.message })),
          ),
          Effect.flatMap(({ exitCode, output, overDisk }) =>
            Option.isSome(overDisk)
              ? Effect.fail(new PageBuildFailed({ stage, message: overDisk.value }))
              : exitCode === 0
                ? Effect.void
                : Effect.fail(
                    new PageBuildFailed({
                      stage,
                      message:
                        exitCode === KILLED || exitCode === 137
                          ? `The page's ${stage} was stopped: it used more than ${Math.round(memoryBytes / 1024 ** 2)} MB of memory.`
                          : stage === "install"
                            ? `Installing the app's dependencies failed (exit ${exitCode}):\n${outputTail(output)}`
                            : `vite build failed (exit ${exitCode}):\n${outputTail(output)}`,
                    }),
                  ),
          ),
          (ran) =>
            sweeping
              ? Effect.gen(function* () {
                  const exit = yield* Effect.exit(ran);
                  yield* sweep(stage, root);
                  return yield* exit;
                })
              : ran,
        );
      };

      const measuredWhole = <A extends { readonly changed: boolean }>(
        once: Effect.Effect<A>,
        tries = MEASURE_TRIES,
      ): Effect.Effect<A> =>
        once.pipe(
          Effect.flatMap((measured) =>
            measured.changed && tries > 1
              ? measuredWhole(once, tries - 1)
              : Effect.succeed(measured),
          ),
        );

      const filesOf = (directory: string) =>
        measuredWhole(
          capture("/usr/bin/find", [directory, "-xdev", "-print0"], {
            PATH: "/usr/bin:/bin",
          }).pipe(
            Effect.map((listed) => ({
              changed: Option.isSome(listed) && cutShortByChange(listed.value.output),
              listed,
            })),
          ),
        ).pipe(
          Effect.map(({ changed, listed }) =>
            changed
              ? Option.none<number>()
              : Option.map(listed, ({ output }) => countedEntries(output)),
          ),
        );

      const measuredOnce = (directory: string) =>
        capture("/usr/bin/du", ["-sk", directory], { PATH: "/usr/bin:/bin" }).pipe(
          Effect.map(
            (
              listed,
            ): { readonly kilobytes?: number; readonly why: string; readonly changed: boolean } => {
              if (Option.isNone(listed)) return { why: "du did not answer", changed: false };
              const output = listed.value.output;
              const odd = output
                .split("\n")
                .find(
                  (line) =>
                    line !== "" &&
                    !/^\d+\s/u.test(line) &&
                    !line.endsWith("No such file or directory"),
                );
              if (odd !== undefined) return { why: odd.trim(), changed: false };
              const kilobytes = /^(\d+)\s/mu.exec(output)?.[1];
              if (kilobytes !== undefined)
                return { kilobytes: Number(kilobytes), why: "", changed: false };
              return cutShortByChange(output)
                ? { why: "the directory kept changing while du measured it", changed: true }
                : { why: "du printed no total", changed: false };
            },
          ),
        );
      const kilobytesOf = (directory: string) => measuredWhole(measuredOnce(directory));

      const diskProblem = (root: string, disk: DiskBudget) =>
        Effect.gen(function* () {
          const limits = disk.stage === "build" ? "page limits" : "install limits";
          const whole =
            disk.stage === "build"
              ? "the limit for a whole page"
              : "the limit for a page's install";
          const stopped = `The ${disk.stage} was stopped and nothing was kept.`;
          const output = disk.output;
          const largeFileOf =
            output === undefined
              ? Effect.succeed(Option.none<string>())
              : capture(
                  "/usr/bin/find",
                  [output, "-type", "f", "-size", `+${PAGE_LIMITS.fileBytes}c`, "-print", "-quit"],
                  { PATH: "/usr/bin:/bin" },
                ).pipe(
                  Effect.map((listed) =>
                    Option.fromUndefinedOr(
                      Option.getOrUndefined(listed)
                        ?.output.split("\n")
                        .find((line) => line.startsWith(`${output}${path.sep}`)),
                    ),
                  ),
                );
          const [large, made, used] = yield* Effect.all(
            [largeFileOf, filesOf(root), kilobytesOf(root)],
            { concurrency: 3 },
          );
          if (output !== undefined && Option.isSome(large))
            return Option.some(
              `The page's ${disk.stage} wrote more than the ${limits} allow: ${path.relative(output, large.value)} passed ${size(PAGE_LIMITS.fileBytes)}, the limit for one file. ${stopped}`,
            );
          if (Option.isSome(made) && made.value > disk.files)
            return Option.some(
              `The page's ${disk.stage} made more files than the ${limits} allow: past ${disk.limitFiles.toLocaleString("en-US")}, ${whole}. ${stopped}`,
            );
          if (used.kilobytes === undefined)
            return Option.some(
              `The page's ${disk.stage} made part of its directory impossible to measure (du: ${used.why.replace(/^du: /u, "").replaceAll(root, "the build's directory")}), so what it wrote could not be held to the ${limits}. ${stopped}`,
            );
          if (used.kilobytes > disk.kilobytes)
            return Option.some(
              `The page's ${disk.stage} wrote more than the ${limits} allow: it wrote past ${size(disk.limitBytes)}, ${whole}. ${stopped}`,
            );
          return Option.none<string>();
        });

      const overMemory = (pid: number, limit: number, root: string) =>
        Effect.gen(function* () {
          const resident = new Map<number, number>();
          const grouped = yield* capture("/bin/ps", ["-A", "-o", "pid=,pgid=,rss="], {
            PATH: "/usr/bin:/bin",
          });
          for (const [member, group, rss] of Option.match(grouped, {
            onNone: () => [],
            onSome: ({ output }) => output.split("\n").map((line) => line.trim().split(/\s+/u)),
          }))
            if (Number(group) === pid) resident.set(Number(member), Number(rss) * 1024);
          if (sweeping) {
            const listed = sweepReply(
              yield* capture(
                bun.value,
                [sweepFile, "list", String(process.pid), root, path.join(root, "tmp"), homedir()],
                sweepEnv,
              ),
            );
            for (const found of Option.getOrUndefined(listed)?.processes ?? [])
              resident.set(found.pid, found.rss);
          }
          return [...resident.values()].reduce((sum, rss) => sum + rss, 0) > limit;
        });

      const build = (source: PageSource) =>
        Effect.scoped(
          Effect.gen(function* () {
            const problem =
              sourceProblem(source) ??
              registryOnlyProblem(source, options.registry ?? "https://registry.npmjs.org/");
            if (problem !== undefined)
              return yield* new PageBuildFailed({ stage: "source", message: problem });
            const root = yield* fs.realPath(
              yield* fs.makeTempDirectoryScoped({ prefix: "page-", directory: scratch }),
            );
            yield* Effect.addFinalizer(() =>
              capture("/bin/chmod", ["-R", "u+rwx", root], { PATH: "/usr/bin:/bin" }),
            );
            const app = path.join(root, "app");
            const home = path.join(root, "home");
            const temporary = path.join(root, "tmp");
            const output = path.join(root, "out");
            const cache = path.join(root, "cache");
            for (const directory of [app, home, temporary, output, cache])
              yield* fs.makeDirectory(directory, { recursive: true });
            yield* writeSource(app, source, options.appsPackage);
            const env = {
              PATH: platform === "linux" ? "/usr/bin:/bin" : "/usr/bin:/bin",
              HOME: home,
              TMPDIR: temporary,
              NO_COLOR: "1",
              CI: "1",
              BUN_INSTALL_CACHE_DIR: cache,
            };
            const installStarted = yield* Clock.currentTimeMillis;
            yield* Effect.scoped(
              Effect.gen(function* () {
                const proxy = yield* registryProxy(
                  options.registry ?? "https://registry.npmjs.org/",
                ).pipe(
                  Effect.mapError(
                    (error) =>
                      new PageBuildFailed({
                        stage: "install",
                        message: `The page's install could not reach the package registry through Executor: ${error.message}`,
                      }),
                  ),
                );
                const registryBase = (options.registry ?? "https://registry.npmjs.org/").replace(
                  /\/?$/u,
                  "/",
                );
                for (const lockfile of [
                  "bun.lock",
                  "package-lock.json",
                  "yarn.lock",
                  "pnpm-lock.yaml",
                ]) {
                  const located = path.join(app, lockfile);
                  if (!(yield* fs.exists(located))) continue;
                  yield* fs.writeFileString(
                    located,
                    (yield* fs.readFileString(located)).replaceAll(registryBase, proxy.url),
                  );
                }
                yield* run(
                  "install",
                  root,
                  {
                    read: [...systemRead, ...(platform === "linux" ? ["/proc"] : [])],
                    write: [app, home, temporary, cache],
                    tcpConnect: [proxy.port],
                    sockets: "internet",
                    env: { ...env, NPM_CONFIG_REGISTRY: proxy.url, BUN_CONFIG_REGISTRY: proxy.url },
                    cwd: app,
                  },
                  [
                    "install",
                    "--ignore-scripts",
                    "--no-progress",
                    ...(platform === "linux" ? ["--backend=copyfile"] : []),
                    ...(hasLockfile(source) ? ["--frozen-lockfile"] : []),
                  ],
                  options.installTimeout ?? SANDBOX_LIMITS.install,
                  {
                    stage: "install",
                    kilobytes:
                      ((yield* kilobytesOf(root)).kilobytes ?? 0) + Math.ceil(installBytes / 1024),
                    files:
                      Option.getOrElse(yield* filesOf(root), () => 0) + SANDBOX_LIMITS.installFiles,
                    limitBytes: installBytes,
                    limitFiles: SANDBOX_LIMITS.installFiles,
                  },
                ).pipe(
                  Effect.mapError((failure) => {
                    const elsewhere = [
                      ...new Set(
                        [...failure.message.matchAll(/https?:\/\/[^\s"'<>)]+/gu)]
                          .map((match) => match[0])
                          .filter((address) => !address.startsWith(proxy.url)),
                      ),
                    ];
                    return elsewhere.length === 0
                      ? failure
                      : new PageBuildFailed({
                          stage: failure.stage,
                          message: `${failure.message}\nThe page's install reaches only the package registry, through Executor, so nothing at another address is fetched: ${elsewhere.slice(0, 3).join(", ")}. A dependency named by an address must be published to the registry and depended on by version, and a registry that serves its packages from another host is not supported.`,
                        });
                  }),
                );
              }),
            );
            const installMs = (yield* Clock.currentTimeMillis) - installStarted;
            yield* injectAppsPackage(app, options.appsPackage);
            const vite = yield* viteOf(app);
            const installed = (yield* kilobytesOf(root)).kilobytes;
            if (installed === undefined)
              return yield* new PageBuildFailed({
                stage: "build",
                message: "The size of the page's build directory could not be measured.",
              });
            const buildStarted = yield* Clock.currentTimeMillis;
            const ui = path.join(app, "ui");
            yield* run(
              "build",
              root,
              {
                read: systemRead,
                write: [app, home, temporary, output],
                tcpConnect: [],
                sockets: "none",
                env: { PATH: env.PATH, HOME: home, TMPDIR: temporary, NO_COLOR: "1", CI: "1" },
                cwd: ui,
                inline: { cwd: ui },
                procFiles: [
                  "/proc/meminfo",
                  "/proc/cpuinfo",
                  "/proc/stat",
                  "/proc/sys/kernel",
                  "/proc/sys/vm",
                ],
              },
              [vite, "build", "--outDir", output, "--emptyOutDir"],
              options.buildTimeout ?? SANDBOX_LIMITS.build,
              {
                stage: "build",
                output,
                kilobytes: installed + Math.ceil(PAGE_LIMITS.totalBytes / 1024),
                files: Option.getOrElse(yield* filesOf(root), () => 0) + PAGE_LIMITS.files,
                limitBytes: PAGE_LIMITS.totalBytes,
                limitFiles: PAGE_LIMITS.files,
              },
            );
            const buildMs = (yield* Clock.currentTimeMillis) - buildStarted;
            const files = yield* collectOutput(output);
            const described = yield* describeBuiltPage(files, source, {
              builtBy: "host",
              installMs,
              buildMs,
            });
            const hostWarnings = [unsweptWarning, unscopedWarning].filter(
              (warning) => warning !== undefined,
            );
            return hostWarnings.length === 0
              ? described
              : { ...described, warnings: [...described.warnings, ...hostWarnings] };
          }),
        ).pipe(
          Effect.catchTag("PlatformError", (error) =>
            Effect.fail(new PageBuildFailed({ stage: "output", message: error.message })),
          ),
          Effect.withSpan("apps-host.sandboxed-page-build", { attributes: { platform } }),
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
        );

      yield* Effect.logInfo("App pages are built in a sandbox", { platform, bun: bun.value });
      return Layer.succeed(PageBuilder, PageBuilder.of({ build }));
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("App pages are not built here", {
          reason: `the page-build sandbox could not be prepared: ${String(error)}`,
        }).pipe(Effect.as(noPageBuilder)),
      ),
    ),
  );

const scopeEnv = (): Record<string, string> => {
  const runtime =
    process.env.XDG_RUNTIME_DIR ??
    (typeof process.getuid === "function" ? `/run/user/${process.getuid()}` : undefined);
  return {
    PATH: "/usr/bin:/bin",
    ...(runtime === undefined ? {} : { XDG_RUNTIME_DIR: runtime }),
    ...(process.env.DBUS_SESSION_BUS_ADDRESS === undefined
      ? {}
      : { DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS }),
  };
};

const unzipOne = (archive: Uint8Array, name: string): Uint8Array | undefined => {
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  let end = archive.byteLength - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end -= 1;
  if (end < 0) return undefined;
  const entries = view.getUint16(end + 10, true);
  let offset = view.getUint32(end + 16, true);
  for (let index = 0; index < entries; index += 1) {
    if (view.getUint32(offset, true) !== 0x02014b50) return undefined;
    const method = view.getUint16(offset + 10, true);
    const compressed = view.getUint32(offset + 20, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const local = view.getUint32(offset + 42, true);
    const entry = new TextDecoder().decode(archive.subarray(offset + 46, offset + 46 + nameLength));
    if (entry === name) {
      const start =
        local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const data = archive.subarray(start, start + compressed);
      return method === 0 ? data : method === 8 ? inflateRawSync(data) : undefined;
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return undefined;
};
