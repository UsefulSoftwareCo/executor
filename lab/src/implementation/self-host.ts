import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { archivesVariable } from "../../../apps/hosted/self-host/scripts/workerd-pin.ts";
import {
  givenStages,
  imagesForBuild,
  localImageIds,
  pinnedContexts,
  pinnedTag,
  takesPackageCache,
} from "../../../apps/hosted/self-host/scripts/image-stages.ts";
import { linkImagePackages } from "../../../apps/hosted/self-host/scripts/image-packages.ts";
import { Clock, Deferred, Effect, Exit, FileSystem, Path, Schema, Scope, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { forwarder } from "./forwarder.ts";
import { currentSession } from "./session.ts";
import { offlineEnvironment } from "../contracts/offline.ts";
import {
  dockerfileImages,
  pullCommand,
  suiteDockerfiles,
  suiteImages,
} from "../contracts/images.ts";
import {
  isRunImage,
  leftRunImages,
  runImageLabel,
  type FoundImage,
  type RunImageRepository,
} from "../contracts/run-image.ts";
import { scaled, scaledText } from "../contracts/time-scale.ts";
import { containerLoss, killedExitCode, noteKilledContainer } from "./memory-kills.ts";
import { npmRegistryPort, readyLine as registryReady } from "./npm-registry-server.ts";
import { runtimeStorageNeeds } from "../contracts/memory-storage.ts";
import {
  describeMemoryStorage,
  inspectMemoryRoot,
  linuxMemoryRoot,
  memoryDirectory,
  memoryFilesystemType,
  MemoryStorageRefused,
  storagePlace,
} from "./memory-storage.ts";

export const selfHostDefaults = {
  copyImage: suiteImages[0],
  besideImage: suiteImages[1],
  besideReadyWithinSeconds: 60,
  label: "executor-lab=self-host",
  readyWithinSeconds: 300,
  stopWithinSeconds: 30,
  port: 4400,
} as const;

export class SelfHostFailed extends Schema.TaggedError<SelfHostFailed>()("SelfHostFailed", {
  step: Schema.Literals([
    "build",
    "network",
    "volume",
    "run",
    "inspect",
    "ready",
    "copy",
    "registry",
    "stand-in",
  ]),
  detail: Schema.String,
}) {
  override get message() {
    return `Self-host ${this.step} failed: ${this.detail}`;
  }
}

const ready = /Executor is ready at /u;
const readyOrRefused = /Executor is ready at |Executor did not start/u;

const docker = (step: SelfHostFailed["step"], args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const child = yield* spawner.spawn(
        ChildProcess.make("docker", args, { stdout: "pipe", stderr: "pipe", stdin: "ignore" }),
      );
      const [stdout, stderr, code] = yield* Effect.all(
        [
          child.stdout.pipe(Stream.decodeText, Stream.mkString),
          child.stderr.pipe(Stream.decodeText, Stream.mkString),
          child.exitCode,
        ],
        { concurrency: 3 },
      );
      if (args[0] === "run" && code === killedExitCode)
        noteKilledContainer({ id: undefined, what: `of its "${step}" step`, flagged: false });
      if (code !== 0)
        return yield* new SelfHostFailed({ step, detail: `docker ${args[0]}: ${stderr.trim()}` });
      return stdout.trim();
    }),
  ).pipe(
    Effect.catchTag("PlatformError", (error) =>
      Effect.fail(new SelfHostFailed({ step, detail: error.message })),
    ),
  );

const EndedContainer = Schema.fromJsonString(
  Schema.Struct({
    Name: Schema.String,
    State: Schema.Struct({ ExitCode: Schema.Int, OOMKilled: Schema.Boolean }),
  }),
);

const dockerSentSigkill = (step: SelfHostFailed["step"], id: string, sinceMs: number) =>
  Effect.gen(function* () {
    const untilMs = yield* Clock.currentTimeMillis;
    const signals = yield* docker(step, [
      "events",
      "--since",
      String(sinceMs / 1000),
      "--until",
      String(untilMs / 1000),
      "--filter",
      `container=${id}`,
      "--filter",
      "event=kill",
      "--format",
      "{{.Actor.Attributes.signal}}",
    ]);
    return signals.split("\n").includes("9");
  });

export const containerExitCode = (step: SelfHostFailed["step"], id: string) =>
  docker(step, ["wait", id]).pipe(Effect.map(Number));

const judged = new Set<string>();

const stopContainer = (step: SelfHostFailed["step"], id: string) =>
  Effect.gen(function* () {
    const asked = yield* Clock.currentTimeMillis;
    const stopped = yield* Effect.exit(
      docker(step, ["stop", "--time", String(scaled(selfHostDefaults.stopWithinSeconds)), id]),
    );
    const reachedLimit =
      (yield* Clock.currentTimeMillis) - asked >= scaled(selfHostDefaults.stopWithinSeconds) * 1000;
    if (!judged.has(id)) {
      const { Name, State } = yield* docker(step, [
        "inspect",
        "-f",
        '{"Name":{{json .Name}},"State":{{json .State}}}',
        id,
      ]).pipe(Effect.flatMap(Schema.decodeUnknownEffect(EndedContainer)), Effect.orDie);
      const sent =
        State.ExitCode === killedExitCode &&
        (yield* dockerSentSigkill(step, id, asked).pipe(Effect.orDie));
      judged.add(id);
      const loss = containerLoss(State, { reachedLimit, dockerSentSigkill: sent });
      if (loss !== undefined)
        noteKilledContainer({ id, what: Name.slice(1), flagged: loss === "flagged" });
    }
    yield* stopped;
  });

const present = (image: string, digests: ReadonlySet<string>) => {
  const at = image.indexOf("@");
  const pinned = pinnedTag(image);
  if (at >= 0 && (digests.has(image.slice(at + 1)) || pinned === undefined))
    return Effect.succeed(digests.has(image.slice(at + 1)));
  if (pinned !== undefined) return Effect.sync(() => localImageIds(pinned) !== undefined);
  return Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const child = yield* spawner.spawn(
        ChildProcess.make("docker", ["image", "inspect", "--format", "{{.Id}}", image], {
          stdout: "ignore",
          stderr: "ignore",
          stdin: "ignore",
        }),
      );
      return (yield* child.exitCode) === 0;
    }),
  ).pipe(Effect.orElseSucceed(() => false));
};

export const requireSuiteImages = (checkout: string, given: ReadonlySet<string> = new Set()) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const named = new Set<string>(suiteImages);
    for (const file of suiteDockerfiles) {
      const text = yield* fs
        .readFileString(path.join(checkout, file))
        .pipe(
          Effect.mapError(
            (error) => new SelfHostFailed({ step: "build", detail: `${file}: ${error.message}` }),
          ),
        );
      for (const image of given.size === 0 ? dockerfileImages(text) : imagesForBuild(text, given))
        named.add(image);
    }
    const listed = yield* docker("build", [
      "image",
      "ls",
      "--all",
      "--digests",
      "--no-trunc",
      "--format",
      "{{.ID}} {{.Digest}}",
    ]);
    const digests = new Set(listed.split(/\s+/u).filter((entry) => entry.startsWith("sha256:")));
    const missing: Array<string> = [];
    for (const image of named) if (!(yield* present(image, digests))) missing.push(image);
    if (missing.length > 0)
      return yield* new SelfHostFailed({
        step: "build",
        detail: `${missing.length === 1 ? "this image is" : "these images are"} not on this machine, and the suite never reaches a registry for them: ${missing.join(", ")}. Run \`${pullCommand}\` before the suite.`,
      });
  });

export const workerdArchiveArgs = (archives: string): ReadonlyArray<string> =>
  archives === ""
    ? []
    : [
        "--build-context",
        `workerd-archives=${archives}`,
        "--build-arg",
        `${archivesVariable}=/workerd-archives`,
      ];

export const imageBunCacheVariable = "EXECUTOR_IMAGE_BUN_CACHE";

export const givenInputArgs = (
  stages: ReadonlyArray<{ readonly stage: string; readonly tag: string }>,
  packages: string | undefined,
): ReadonlyArray<string> => [
  ...stages.flatMap(({ stage, tag }) => ["--build-context", `${stage}=docker-image://${tag}`]),
  ...(packages === undefined
    ? []
    : ["--build-context", `bun-cache=${packages}`, "--build-arg", "EXECUTOR_PACKAGES=cache"]),
];

const givenInputs = (checkout: string, dockerfile: string, bunCache: string) =>
  Effect.try({
    try: () => {
      const stages = givenStages(checkout, process.arch, localImageIds);
      const bases = pinnedContexts(
        imagesForBuild(dockerfile, new Set(stages.map(({ stage }) => stage))),
        localImageIds,
      );
      return {
        stages,
        bases,
        packages:
          bunCache === "" || !takesPackageCache(dockerfile)
            ? undefined
            : linkImagePackages(checkout, bunCache).directory,
      };
    },
    catch: (error) =>
      new SelfHostFailed({ step: "build", detail: `the build's given inputs: ${String(error)}` }),
  });

export const buildSelfHostImage = (options: {
  readonly checkout: string;
  readonly logFile: string;
  readonly builder?: string;
  readonly tag: string;
  readonly labels?: Readonly<Record<string, string>>;
  readonly workerdArchives?: string;
  readonly bunCache?: string;
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const begin = yield* Clock.currentTimeMillis;
      const dockerfile = yield* fs
        .readFileString(`${options.checkout}/apps/hosted/self-host/Dockerfile`)
        .pipe(
          Effect.mapError(
            (error) =>
              new SelfHostFailed({ step: "build", detail: `Dockerfile: ${error.message}` }),
          ),
        );
      const given = yield* givenInputs(
        options.checkout,
        dockerfile,
        options.bunCache ?? process.env[imageBunCacheVariable] ?? "",
      );
      yield* requireSuiteImages(options.checkout, new Set(given.stages.map(({ stage }) => stage)));
      yield* fs.makeDirectory(options.logFile.slice(0, options.logFile.lastIndexOf("/")), {
        recursive: true,
      });
      const log = yield* fs.open(options.logFile, { flag: "a", mode: 0o600 });
      yield* log.writeAll(
        new TextEncoder().encode(
          `self-host image: given ${given.stages.length + given.bases.length === 0 ? "no stages" : [...given.stages, ...given.bases].map(({ stage, tag: image }) => `${stage} as ${image}`).join(", ")}; packages ${given.packages === undefined ? "from the registry" : `from ${given.packages}, with no network`}\n`,
        ),
      );
      const code = yield* Effect.scoped(
        Effect.gen(function* () {
          const child = yield* spawner.spawn(
            ChildProcess.make(
              "docker",
              [
                "buildx",
                "build",
                ...(options.builder === undefined ? [] : ["--builder", options.builder]),
                "--progress",
                "plain",
                "--load",
                "--label",
                selfHostDefaults.label,
                ...Object.entries(options.labels ?? {}).flatMap(([key, value]) => [
                  "--label",
                  `${key}=${value}`,
                ]),
                "--build-arg",
                "EXECUTOR_BUILD_VERSION=lab",
                ...workerdArchiveArgs(
                  options.workerdArchives ?? process.env[archivesVariable] ?? "",
                ),
                ...givenInputArgs([...given.stages, ...given.bases], given.packages),
                "-f",
                "apps/hosted/self-host/Dockerfile",
                "-t",
                options.tag,
                ".",
              ],
              {
                cwd: options.checkout,
                stdout: "pipe",
                stderr: "pipe",
                stdin: "ignore",
                env: { BUILDX_GIT_INFO: "false" },
                extendEnv: true,
              },
            ),
          );
          yield* child.all.pipe(
            Stream.runForEach((bytes) => log.writeAll(bytes)),
            Effect.forkScoped,
          );
          return yield* child.exitCode;
        }),
      ).pipe(
        Effect.catchTag("PlatformError", (error) =>
          Effect.fail(new SelfHostFailed({ step: "build", detail: error.message })),
        ),
      );
      if (code !== 0)
        return yield* new SelfHostFailed({ step: "build", detail: `see ${options.logFile}` });
      const image = yield* docker("build", ["image", "inspect", "-f", "{{.Id}}", options.tag]);
      return {
        tag: options.tag,
        image,
        seconds: ((yield* Clock.currentTimeMillis) - begin) / 1000,
        given: given.stages.map(({ stage }) => stage),
        packagesGiven: given.packages !== undefined,
      };
    }),
  );

const ImageLabels = Schema.fromJsonString(
  Schema.NullOr(Schema.Record(Schema.String, Schema.String)),
);

const labelsOf = (name: string) =>
  docker("build", ["image", "inspect", "-f", "{{json .Config.Labels}}", name]).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(ImageLabels)),
    Effect.orElseSucceed(() => null),
    Effect.map((labels) => labels ?? {}),
  );

// external: without force, Docker refuses to remove an image's last name while a container uses it, and --no-prune keeps it from removing other images.
export const removeRunImage = (repository: RunImageRepository, name: string) =>
  Effect.gen(function* () {
    if (!isRunImage(repository, { name, labels: yield* labelsOf(name) })) return false;
    return yield* docker("build", ["image", "rm", "--no-prune", name]).pipe(Effect.isSuccess);
  });

const runImagesHere = (repository: RunImageRepository) =>
  Effect.gen(function* () {
    const names = yield* docker("build", [
      "image",
      "ls",
      "--filter",
      `label=${runImageLabel}`,
      "--format",
      "{{.Repository}}:{{.Tag}}",
      repository,
    ]);
    const found: Array<FoundImage> = [];
    for (const name of names.split("\n").filter((line) => line !== "")) {
      const labels = yield* labelsOf(name);
      const hasContainer = yield* docker("build", [
        "container",
        "ls",
        "--all",
        "--quiet",
        "--filter",
        `ancestor=${name}`,
      ]).pipe(
        Effect.map((ids) => ids !== ""),
        Effect.orElseSucceed(() => true),
      );
      found.push({ name, labels, hasContainer });
    }
    return found;
  });

export const removeLeftRunImages = (repository: RunImageRepository) =>
  Effect.gen(function* () {
    const left = leftRunImages(
      repository,
      yield* runImagesHere(repository).pipe(Effect.orElseSucceed(() => [])),
      yield* Clock.currentTimeMillis,
    );
    const removed: Array<string> = [];
    for (const name of left) if (yield* removeRunImage(repository, name)) removed.push(name);
    return removed;
  });

export interface SelfHostInstance {
  readonly url: string;
  readonly address: string;
  readonly container: string;
  readonly volume: string;
  readonly network: string;
  readonly npmRegistry: string | undefined;
  readonly readyMs: number;
  readonly healthy: Effect.Effect<boolean>;
  readonly halt: Effect.Effect<void, SelfHostFailed>;
  readonly stop: Effect.Effect<void>;
}

export type BesideLauncher<E, R> = (
  network: string,
) => Effect.Effect<{ readonly origin: string }, E, R | Scope.Scope>;

export interface NpmRegistryOptions {
  readonly packed: string;
  readonly evidence: string;
}

const followUntil = (
  container: string,
  logFile: string,
  line: (text: string) => boolean,
  step: SelfHostFailed["step"],
  withinSeconds: number,
  onLine: (text: string) => void = () => {},
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    yield* fs.makeDirectory(path.dirname(logFile), { recursive: true });
    const log = yield* fs.open(logFile, { flag: "a", mode: 0o600 });
    const seen = yield* Deferred.make<void>();
    const logs = yield* spawner
      .spawn(
        ChildProcess.make("docker", ["logs", "--follow", container], {
          stdout: "pipe",
          stderr: "pipe",
          stdin: "ignore",
        }),
      )
      .pipe(Effect.mapError((error) => new SelfHostFailed({ step, detail: error.message })));
    const encoder = new TextEncoder();
    for (const stream of [logs.stdout, logs.stderr])
      yield* stream.pipe(
        Stream.decodeText,
        Stream.splitLines,
        Stream.runForEach((text) =>
          log
            .writeAll(encoder.encode(`${text}\n`))
            .pipe(
              Effect.ignore,
              Effect.andThen(Effect.sync(() => onLine(text))),
              Effect.andThen(line(text) ? Deferred.succeed(seen, undefined) : Effect.void),
            ),
        ),
        Effect.ignore,
        Effect.forkScoped,
      );
    yield* Deferred.await(seen).pipe(
      Effect.raceFirst(
        logs.exitCode.pipe(
          Effect.ignore,
          Effect.andThen(
            Effect.fail(
              new SelfHostFailed({
                step,
                detail: `the container exited before it was ready; see ${logFile}`,
              }),
            ),
          ),
        ),
      ),
      Effect.timeoutOrElse({
        duration: `${scaled(withinSeconds)} seconds`,
        orElse: () =>
          Effect.fail(
            new SelfHostFailed({
              step,
              detail: `not ready within ${scaledText(withinSeconds)}; see ${logFile}`,
            }),
          ),
      }),
    );
  });

export interface BesideSpec {
  readonly suffix: string;
  readonly step: SelfHostFailed["step"];
  readonly script: string;
  readonly mounts: ReadonlyArray<readonly [host: string, container: string]>;
  readonly args: ReadonlyArray<string>;
  readonly port: number;
  readonly ready: (line: string) => boolean;
  readonly logFile: string;
  readonly memoryMb?: number;
  readonly onLine?: (line: string) => void;
}

export interface Beside {
  readonly container: string;
  readonly address: string;
  readonly url: string;
}

export const startBeside = (network: string, spec: BesideSpec) =>
  Effect.gen(function* () {
    const container = yield* Effect.acquireRelease(
      docker(spec.step, [
        "run",
        "--detach",
        "--init",
        "--name",
        `${network}-${spec.suffix}`,
        "--label",
        selfHostDefaults.label,
        "--network",
        network,
        "--read-only",
        ...(spec.memoryMb === undefined
          ? []
          : ["--memory", `${spec.memoryMb}m`, "--memory-swap", `${spec.memoryMb}m`]),
        "--user",
        "node",
        "--volume",
        `${fileURLToPath(new URL(spec.script, import.meta.url))}:/stand-in/server.mts:ro`,
        ...spec.mounts.flatMap(([host, inside]) => ["--volume", `${host}:${inside}:ro`]),
        selfHostDefaults.besideImage,
        "node",
        "/stand-in/server.mts",
        ...spec.args,
      ]),
      (id) =>
        stopContainer(spec.step, id).pipe(
          Effect.ignore,
          Effect.ensuring(docker(spec.step, ["rm", "--volumes", id]).pipe(Effect.ignore)),
        ),
    );
    yield* followUntil(
      container,
      spec.logFile,
      spec.ready,
      spec.step,
      selfHostDefaults.besideReadyWithinSeconds,
      spec.onLine,
    );
    const address = yield* docker(spec.step, [
      "inspect",
      "-f",
      `{{(index .NetworkSettings.Networks "${network}").IPAddress}}`,
      container,
    ]);
    return { container, address, url: `http://${address}:${spec.port}` } satisfies Beside;
  });

const startNpmRegistry = (network: string, options: NpmRegistryOptions) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const started = yield* startBeside(network, {
      suffix: "npm",
      step: "registry",
      script: "npm-registry-server.ts",
      mounts: [[options.packed, "/registry"]],
      args: ["/registry"],
      port: npmRegistryPort,
      ready: (text) => text.startsWith(registryReady),
      logFile: path.join(options.evidence, "server.log"),
    });
    return started.url;
  });

// external: the image's entrypoint gives an empty /app/data to its own user, as it does a fresh volume, so lab clears the files through a container; Docker must see the same /dev/shm, so a container checks it.
const selfHostData = (name: string) =>
  Effect.gen(function* () {
    if (storagePlace(process.platform) === "in-place")
      return yield* Effect.acquireRelease(
        docker("volume", ["volume", "create", "--label", selfHostDefaults.label, name]),
        () => docker("volume", ["volume", "rm", name]).pipe(Effect.ignore),
      );
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const inContainer = (data: string, command: ReadonlyArray<string>) =>
      docker("volume", [
        "run",
        "--rm",
        "--network",
        "none",
        "--label",
        selfHostDefaults.label,
        "-v",
        `${data}:/data`,
        selfHostDefaults.copyImage,
        ...command,
      ]);
    const directory = yield* memoryDirectory({
      product: "self-host",
      root: linuxMemoryRoot,
      needMb: runtimeStorageNeeds.selfHostMb,
      inspect: inspectMemoryRoot,
      prefix: `${name}-`,
      clear: (held) =>
        inContainer(path.join(held, "data"), [
          "sh",
          "-c",
          "rm -rf /data/..?* /data/.[!.]* /data/*",
        ]).pipe(Effect.ignore),
    }).pipe(
      Effect.mapError((error) => new SelfHostFailed({ step: "volume", detail: error.message })),
    );
    const data = path.join(directory, "data");
    yield* fs
      .makeDirectory(data)
      .pipe(
        Effect.mapError((error) => new SelfHostFailed({ step: "volume", detail: error.message })),
      );
    const seen = Number.parseInt(yield* inContainer(data, ["stat", "-f", "-c", "%t", "/data"]), 16);
    if (seen !== memoryFilesystemType)
      return yield* new SelfHostFailed({
        step: "volume",
        detail: new MemoryStorageRefused({
          product: "self-host",
          root: linuxMemoryRoot,
          detail: `is seen by Docker's containers as a filesystem of type 0x${seen.toString(16)} at ${data}, not the memory filesystem lab sees, so Docker does not share this machine's /dev/shm`,
        }).message,
      });
    return data;
  });

export const copySelfHostVolume = (from: string, to: string) =>
  docker("copy", [
    "run",
    "--rm",
    "--network",
    "none",
    "--label",
    selfHostDefaults.label,
    "-v",
    `${from}:/from:ro`,
    "-v",
    `${to}:/to`,
    selfHostDefaults.copyImage,
    "cp",
    "-a",
    "/from/.",
    "/to/",
  ]);

// external: the archive keeps the image's own user as the owner of its files, which only root can give them.
const unpackIntoVolume = (archive: string, volume: string) =>
  docker("copy", [
    "run",
    "--rm",
    "--network",
    "none",
    "--label",
    selfHostDefaults.label,
    "-v",
    `${archive}:/older.tar.xz:ro`,
    "-v",
    `${volume}:/to`,
    selfHostDefaults.copyImage,
    "tar",
    "-xJf",
    "/older.tar.xz",
    "-C",
    "/to",
    "--strip-components=1",
    "data",
  ]);

export const startSelfHost = <E = never, R = never>(options: {
  readonly logFile: string;
  readonly image: string;
  readonly template?: string;
  readonly olderData?: string;
  readonly environment?: Readonly<Record<string, string>>;
  readonly npmRegistry?: NpmRegistryOptions;
  readonly besides?: ReadonlyArray<BesideLauncher<E, R>>;
  readonly trustLabAsProxy?: boolean;
  readonly mounts?: ReadonlyArray<readonly [volume: string, at: string]>;
  readonly mayRefuse?: boolean;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const outer = yield* Effect.scope;
    const scope = yield* Scope.fork(outer, "sequential");
    const begin = yield* Clock.currentTimeMillis;
    const name = `executor-lab-${randomBytes(6).toString("hex")}`;
    yield* fs.makeDirectory(path.dirname(options.logFile), { recursive: true });
    const log = yield* fs
      .open(options.logFile, { flag: "a", mode: 0o600 })
      .pipe(Scope.provide(scope));

    const network = yield* Effect.acquireRelease(
      docker("network", [
        "network",
        "create",
        "--internal",
        "--label",
        selfHostDefaults.label,
        name,
      ]),
      () => docker("network", ["network", "rm", name]).pipe(Effect.ignore),
    ).pipe(Scope.provide(scope));
    const volume = yield* selfHostData(name).pipe(Scope.provide(scope));
    if (storagePlace(process.platform) === "memory")
      yield* log
        .writeAll(new TextEncoder().encode(`${yield* describeMemoryStorage(volume)}\n`))
        .pipe(Effect.ignore);
    if (options.template !== undefined) yield* copySelfHostVolume(options.template, volume);
    if (options.olderData !== undefined) yield* unpackIntoVolume(options.olderData, volume);

    const origin = yield* forwarder({
      listen: "loopback-both",
      admit: (to) => currentSession()?.egress.instanceSocket(to.host, to.port) ?? (() => undefined),
    }).pipe(
      Scope.provide(scope),
      Effect.mapError((error) => new SelfHostFailed({ step: "run", detail: error.message })),
    );
    const url = `http://localhost:${origin.port}`;
    const registry =
      options.npmRegistry === undefined
        ? undefined
        : yield* startNpmRegistry(name, options.npmRegistry).pipe(Scope.provide(scope));
    const origins: Array<string> = [];
    for (const launch of options.besides ?? []) {
      const started = yield* launch(name).pipe(Scope.provide(scope));
      origins.push(started.origin);
    }
    const gateway =
      options.trustLabAsProxy === true
        ? yield* docker("network", [
            "network",
            "inspect",
            "-f",
            "{{(index .IPAM.Config 0).Gateway}}",
            name,
          ])
        : undefined;
    if (gateway !== undefined && gateway.length === 0)
      return yield* new SelfHostFailed({
        step: "network",
        detail: `the network ${name} has no gateway to list in EXECUTOR_TRUSTED_PROXIES`,
      });
    const environment = {
      BETTER_AUTH_URL: url,
      ...(gateway === undefined ? {} : { EXECUTOR_TRUSTED_PROXIES: gateway }),
      ...offlineEnvironment,
      TZ: "UTC",
      ...(registry === undefined ? {} : { EXECUTOR_NPM_REGISTRY: registry }),
      ...(origins.length === 0 ? {} : { EXECUTOR_URL_ALLOW_HTTP_ORIGINS: JSON.stringify(origins) }),
      ...options.environment,
    };
    const container = yield* Effect.acquireRelease(
      docker("run", [
        "run",
        "--detach",
        "--init",
        "--name",
        name,
        "--label",
        selfHostDefaults.label,
        "--network",
        network,
        "--volume",
        `${volume}:/app/data`,
        ...(options.mounts ?? []).flatMap(([from, at]) => ["--volume", `${from}:${at}`]),
        "--stop-timeout",
        String(scaled(selfHostDefaults.stopWithinSeconds)),
        ...Object.entries(environment).flatMap(([key, value]) => ["--env", `${key}=${value}`]),
        options.image,
      ]),
      (id) =>
        stopContainer("run", id).pipe(
          Effect.ignore,
          Effect.ensuring(docker("run", ["rm", "--volumes", id]).pipe(Effect.ignore)),
        ),
    ).pipe(Scope.provide(scope));

    const address = yield* docker("inspect", [
      "inspect",
      "-f",
      `{{(index .NetworkSettings.Networks "${name}").IPAddress}}`,
      container,
    ]);
    yield* origin.target({ host: address, port: selfHostDefaults.port });

    const announced = yield* Deferred.make<void>();
    const logs = yield* spawner
      .spawn(
        ChildProcess.make("docker", ["logs", "--follow", container], {
          stdout: "pipe",
          stderr: "pipe",
          stdin: "ignore",
        }),
      )
      .pipe(
        Scope.provide(scope),
        Effect.mapError((error) => new SelfHostFailed({ step: "ready", detail: error.message })),
      );
    const encoder = new TextEncoder();
    const watch = (stream: typeof logs.stdout) =>
      stream.pipe(
        Stream.decodeText,
        Stream.splitLines,
        Stream.runForEach((line) =>
          log
            .writeAll(encoder.encode(`${line}\n`))
            .pipe(
              Effect.ignore,
              Effect.andThen(
                (options.mayRefuse === true ? readyOrRefused : ready).test(line)
                  ? Deferred.succeed(announced, undefined)
                  : Effect.void,
              ),
            ),
        ),
        Effect.ignore,
        Effect.forkIn(scope),
      );
    yield* watch(logs.stdout);
    yield* watch(logs.stderr);

    const stop = Scope.close(scope, Exit.void);
    yield* Scope.addFinalizer(outer, stop);
    yield* Deferred.await(announced).pipe(
      Effect.raceFirst(
        logs.exitCode.pipe(
          Effect.ignore,
          Effect.andThen(
            Effect.fail(
              new SelfHostFailed({
                step: "ready",
                detail: `the container exited before it was ready; see ${options.logFile}`,
              }),
            ),
          ),
        ),
      ),
      Effect.timeoutOrElse({
        duration: `${scaled(selfHostDefaults.readyWithinSeconds)} seconds`,
        orElse: () =>
          Effect.fail(
            new SelfHostFailed({
              step: "ready",
              detail: `not ready within ${scaledText(selfHostDefaults.readyWithinSeconds)}`,
            }),
          ),
      }),
      Effect.tapError(() => stop),
    );
    return {
      url,
      address,
      container,
      volume,
      network,
      npmRegistry: registry,
      readyMs: (yield* Clock.currentTimeMillis) - begin,
      healthy: docker("ready", ["exec", container, "executor-host", "health"]).pipe(
        Effect.isSuccess,
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      ),
      halt: stopContainer("run", container).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      ),
      stop,
    } satisfies SelfHostInstance;
  });

const executor1Files = {
  stopped: `printf 'SQLite format 3\\0%s' 'CREATE TABLE "private_executor_selfhost_settings"' > data.db`,
  killed: `printf 'SQLite format 3\\0' > data.db && printf '\\0%s' 'CREATE TABLE "private_executor_selfhost_settings"' > data.db-wal && : > data.db-shm`,
} as const;

export type Executor1State = keyof typeof executor1Files;

export const executor1Volume = (state: Executor1State) =>
  Effect.gen(function* () {
    const volume = `executor-lab-${randomBytes(6).toString("hex")}`;
    yield* Effect.acquireRelease(
      docker("volume", ["volume", "create", "--label", selfHostDefaults.label, volume]),
      () => docker("volume", ["volume", "rm", volume]).pipe(Effect.ignore),
    );
    const inVolume = (script: string, access: "ro" | "rw") =>
      docker("volume", [
        "run",
        "--rm",
        "--network",
        "none",
        "--label",
        selfHostDefaults.label,
        "--workdir",
        "/data",
        "--volume",
        `${volume}:/data:${access}`,
        selfHostDefaults.copyImage,
        "sh",
        "-ec",
        script,
      ]);
    yield* inVolume(
      `${executor1Files[state]}; echo made-up > secret.key; echo made-up > auth-secret.key; chmod 600 *.key; chown -R 65532:65532 .; chmod 755 .`,
      "rw",
    );
    return {
      volume,
      contents: inVolume(
        "find . -exec stat -c '%n %u:%g %a %Y %Z' {} + | sort; find . -type f -exec sha256sum {} + | sort",
        "ro",
      ),
    };
  });
