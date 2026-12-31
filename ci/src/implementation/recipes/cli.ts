import { createHash } from "node:crypto";
import { Effect, FileSystem, Path, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as ResEdit from "resedit";
import type { PlatformTarget } from "../../contracts/products.ts";
import { scanNatives } from "../binaries.ts";
import { chunkProblems, embeddedChunks, onDemandChunks } from "../cli-chunks.ts";
import { Chunks, readAtStart, serverModule, startProblem } from "../cli-start.ts";
import { copyTree } from "../store-local.ts";
import { installedCli } from "../installed-cli.ts";
import { nameProblems, OnDemandNames } from "../on-demand-names.ts";
import { failure, noCheck, type CheckContext, type Recipe } from "../recipe.ts";
import { installInputs, productId, targets, type Target } from "../targets.ts";
import { appsFramework, appsVendorSets, localWeb, runtimeJs, viewer } from "./js.ts";
import { collector } from "./collector.ts";
import { binaryFacts, bundledGit, bunRuntime } from "./natives.ts";
import { stageRuntime, stampTemplatesManifest } from "./runtime.ts";

const recipeFile = "ci/src/implementation/recipes/cli.ts";
const browserCheck = "scripts/releases/check-browser.mjs";
const shared = [
  browserCheck,
  recipeFile,
  "ci/src/implementation/targets.ts",
  "ci/src/implementation/binaries.ts",
];
const chunkSources = [
  "ci/src/implementation/cli-chunks.ts",
  "ci/src/implementation/cli-start.ts",
  "ci/src/implementation/on-demand-names.ts",
  "ci/src/implementation/import-names.ts",
];

export const runtimeStage = (name: PlatformTarget) => productId("runtime-stage", name);
export const cliExecutable = (name: PlatformTarget) => productId("cli-executable", name);
export const cliArchive = (name: PlatformTarget) => productId("cli-archive", name);
export const npmLauncher = productId("npm-launcher");
export const signedInstall = (name: PlatformTarget) => productId("signed-install", name);

export const repository = "UsefulSoftwareCo/executor";
export const cloudOrigin = "https://executor.sh";

export const archiveName = (version: string, target: Target) =>
  `executor-${version}-${target.platform}-${target.arch}.tgz`;

const stageRecipe = (target: Target): Recipe => ({
  id: runtimeStage(target.name),
  target: target.name,
  versioned: false,
  needsSigning: false,
  buildsOn: ["linux", "darwin"],
  sources: [
    ...installInputs,
    ...shared,
    "ci/src/implementation/recipes/runtime.ts",
    "packages/app-templates/executor/**",
    "scripts/releases/runtime-env.mjs",
    "scripts/releases/compile-cache.mjs",
    "scripts/releases/release-identity.mjs",
    "scripts/releases/desktop-bin.mjs",
    "scripts/releases/README.md",
    "scripts/releases/licenses/**",
    "scripts/releases/workerd.exe.manifest",
    "apps/cli/LICENSE",
  ],
  needs: [
    runtimeJs,
    bundledGit(target.name),
    collector(target.name),
    viewer,
    localWeb,
    appsFramework,
    appsVendorSets,
  ],
  values: {},
  outputs: () => [
    { path: "stage", role: "intermediate", kind: "tree" },
    { path: "dependencies.json", role: "intermediate", kind: "file" },
  ],
  writesSourceTree: false,
  build: (context) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const stage = path.join(context.out, "stage");
      const runtime = context.product(runtimeJs);
      const dependencies = yield* stageRuntime({
        root: context.root,
        stage,
        target,
        nodeRuntime: path.join(runtime, "node-runtime"),
        nodeMetafile: path.join(runtime, "node-meta.json"),
        git: path.join(context.product(bundledGit(target.name)), "git"),
        collector: context.product(collector(target.name)),
        viewer: path.join(context.product(viewer), "dist"),
        web: path.join(context.product(localWeb), "dist"),
        framework: path.join(context.product(appsFramework), "dist"),
      });
      yield* copyTree(
        path.join(context.product(appsVendorSets), "vendor"),
        path.join(stage, "packages/apps-host/vendor"),
      );
      yield* fs.copyFile(
        path.join(context.root, "scripts/releases/desktop-bin.mjs"),
        path.join(stage, "bin.mjs"),
      );
      yield* fs.chmod(path.join(stage, "bin.mjs"), 0o755);
      yield* fs.copyFile(
        path.join(context.root, "scripts/releases/release-identity.mjs"),
        path.join(stage, "release-identity.mjs"),
      );
      yield* fs.writeFileString(
        path.join(context.out, "dependencies.json"),
        JSON.stringify(dependencies, null, 2),
      );
      return { packages: String(Object.keys(dependencies).length) };
    }).pipe(failure(context)),
  check: (context) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const scan = yield* scanNatives(path.join(context.files, "stage"), target);
      if (scan.foreign.length > 0)
        return yield* context.fail(
          `The ${target.name} stage holds other platforms' binaries: ${scan.foreign.slice(0, 20).join(", ")}`,
        );
      if (runsHere(target))
        yield* context.run("node", [
          path.join(context.root, browserCheck),
          path.join(context.files, "stage"),
        ]);
      return { "native binaries": String(scan.natives), formats: JSON.stringify(scan.byFormat) };
    }).pipe(failure(context)),
});

const windowsVersion = (version: string) => `${version.replace(/-.*$/u, "")}.0`;

const bunTarget = (target: Target) =>
  `bun-${target.platform === "win32" ? "windows" : target.platform}-${target.arch}${target.platform === "darwin" && target.arch === "x64" ? "-baseline" : ""}`;

export const stampWindowsRuntime = (runtime: string, destination: string, version: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const executable = ResEdit.NtExecutable.from(yield* fs.readFile(runtime), { ignoreCert: true });
    const resources = ResEdit.NtExecutableResource.from(executable);
    const [info, ...extra] = ResEdit.Resource.VersionInfo.fromEntries(resources.entries);
    if (info === undefined || extra.length > 0)
      return yield* Effect.die(new Error(`${runtime} does not hold exactly one version resource`));
    const fileVersion = windowsVersion(version);
    for (const language of info.getAllLanguagesForStringValues())
      info.setStringValues(language, {
        FileDescription: "Executor",
        ProductName: "Executor",
        CompanyName: "Useful Software",
        FileVersion: fileVersion,
        ProductVersion: fileVersion,
        InternalName: "",
        OriginalFilename: "",
      });
    info.setFileVersion(fileVersion);
    info.setProductVersion(fileVersion);
    info.outputToResourceEntries(resources.entries);
    resources.outputResource(executable);
    yield* fs.writeFile(destination, new Uint8Array(executable.generate()));
    yield* fs.chmod(destination, 0o755);
    return destination;
  });

const isServer = (file: string) => serverModule.test(file);

export const compileArguments = (executable: string, runtime: ReadonlyArray<string>) => [
  "build",
  "--compile",
  "--splitting",
  "--bytecode",
  "--format=esm",
  "--metafile=chunks.json",
  ...runtime,
  "--no-compile-autoload-dotenv",
  "--no-compile-autoload-bunfig",
  "--no-compile-autoload-tsconfig",
  "--compile-autoload-package-json",
  "cli.mjs",
  "--outfile",
  executable,
];

const executableRecipe = (target: Target): Recipe => ({
  id: cliExecutable(target.name),
  target: target.name,
  versioned: target.platform === "win32",
  needsSigning: false,
  buildsOn: ["linux", "darwin"],
  sources: [...shared, ...chunkSources],
  needs: [runtimeJs, bunRuntime(target.name)],
  values: {},
  outputs: () => [{ path: target.executable, role: "intermediate", kind: "file" }],
  writesSourceTree: false,
  build: (context) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fs = yield* FileSystem.FileSystem;
      const work = path.join(context.scratch, "compile");
      yield* copyTree(path.join(context.product(runtimeJs), "standalone"), work);
      const runtime = path.join(context.product(bunRuntime(target.name)), target.bun);
      const compileWith =
        target.platform === "win32" && context.version !== undefined
          ? yield* stampWindowsRuntime(runtime, path.join(work, target.bun), context.version)
          : runtime;
      yield* context.run(
        "bun",
        compileArguments(target.executable, [
          `--target=${bunTarget(target)}`,
          `--compile-executable-path=${compileWith}`,
        ]),
        { cwd: work },
      );
      const { outputs } = yield* fs
        .readFileString(path.join(work, "chunks.json"))
        .pipe(
          Effect.flatMap(
            Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({ outputs: Chunks }))),
          ),
        );
      const start = readAtStart(outputs, "cli.mjs");
      const early = startProblem(start.modules, [serverModule]);
      if (early !== undefined) return yield* context.fail(early);
      if (!Object.values(outputs).some(({ inputs }) => Object.keys(inputs).some(isServer)))
        return yield* context.fail(`${target.executable} holds no chunk named like the server`);
      const embedded = embeddedChunks(yield* fs.readFile(path.join(work, target.executable)));
      const problems = chunkProblems(embedded, outputs, "cli.mjs");
      if (problems.length > 0)
        return yield* context.fail(
          `${target.executable} lacks code its commands load: ${problems.slice(0, 5).join("; ")}${problems.length > 5 ? ` and ${problems.length - 5} more` : ""}`,
        );
      const expected = yield* fs
        .readFileString(path.join(context.product(runtimeJs), "on-demand.json"))
        .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(OnDemandNames))));
      const nameless = yield* nameProblems(context.root, embedded, outputs, expected);
      if (nameless.length > 0)
        return yield* context.fail(
          `${target.executable} loads code without the names its callers read: ${nameless.join("; ")}`,
        );
      yield* fs.copyFile(
        path.join(work, target.executable),
        path.join(context.out, target.executable),
      );
      yield* fs.chmod(path.join(context.out, target.executable), 0o755);
      return {
        "JavaScript bytes parsed before any command": String(start.bytes),
        "JavaScript chunks in the executable": String(embedded.chunks.size),
        "chunks loaded on demand that have every name their source has": String(
          onDemandChunks(embedded).onDemand.length - 1,
        ),
      };
    }).pipe(failure(context)),
  check: (context) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      return yield* binaryFacts(context, path.join(context.files, target.executable), target);
    }),
});

const AnalyticsConfig = Schema.Struct({ key: Schema.String, host: Schema.String });

export const releaseAnalytics = (): typeof AnalyticsConfig.Type | undefined => {
  const key = (process.env.EXECUTOR_POSTHOG_PUBLIC_KEY ?? "").trim();
  const host = (process.env.EXECUTOR_POSTHOG_HOST ?? "").trim();
  if ((key === "") !== (host === ""))
    throw new Error("Set both EXECUTOR_POSTHOG_PUBLIC_KEY and EXECUTOR_POSTHOG_HOST, or neither.");
  return key === "" ? undefined : { key, host };
};

const analyticsValue = () => {
  const analytics = releaseAnalytics();
  return analytics === undefined
    ? "none"
    : createHash("sha256").update(`${analytics.key}\n${analytics.host}`).digest("hex");
};

export const writeReleaseIdentity = (directory: string, version: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const analytics = releaseAnalytics();
    yield* fs.writeFileString(
      path.join(directory, "release.json"),
      `${JSON.stringify(analytics === undefined ? { version } : { version, analytics })}\n`,
    );
  });

const archiveFiles = (target: Target) => [
  target.executable,
  "runtime",
  "apps",
  "packages",
  "licenses",
  "runtime-packages.txt",
  "README.md",
  "LICENSE",
];

export const assembleUnversioned = (
  stage: string,
  executable: string,
  install: string,
  target: Target,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const modules = path.join(install, "runtime", "node_modules");
    yield* fs.makeDirectory(modules, { recursive: true });
    for (const directory of [
      path.join(stage, "node_modules"),
      path.join(stage, "runtime/node_modules"),
    ])
      for (const name of (yield* fs.readDirectory(directory)).toSorted()) {
        if (name === "dugite") continue;
        yield* copyTree(path.join(directory, name), path.join(modules, name));
      }
    yield* copyTree(path.join(stage, "node_modules/dugite/git"), path.join(install, "runtime/git"));
    for (const resource of [
      "apps",
      "packages",
      "licenses",
      "runtime-packages.txt",
      "README.md",
      "LICENSE",
    ])
      yield* copyTree(path.join(stage, resource), path.join(install, resource));
    yield* fs.copyFile(executable, path.join(install, target.executable));
    yield* fs.chmod(path.join(install, target.executable), 0o755);
  });

export const stampInstall = (install: string, target: Target, version: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* stampTemplatesManifest(install, version);
    yield* writeReleaseIdentity(path.join(install, "runtime"), version);
    yield* fs.writeFileString(
      path.join(install, "package.json"),
      JSON.stringify(
        {
          name: "executor",
          version: `${version}-${target.platform}-${target.arch}`,
          private: true,
          description: "Executor for one platform, started by the executor package",
          license: "MIT",
          homepage: cloudOrigin,
          repository: { type: "git", url: `https://github.com/${repository}.git` },
          os: [target.platform],
          cpu: [target.arch],
          files: archiveFiles(target),
        },
        null,
        2,
      ),
    );
  });

export const packArchive = (
  context: Pick<CheckContext, "run">,
  install: string,
  destination: string,
) =>
  context.run("npm", ["pack", "--ignore-scripts", "--pack-destination", destination], {
    cwd: install,
  });

const runsHere = (target: Target) =>
  target.platform === process.platform && target.arch === process.arch;

const archiveRecipe = (target: Target): Recipe => ({
  id: cliArchive(target.name),
  target: target.name,
  versioned: true,
  needsSigning: false,
  buildsOn: ["linux", "darwin"],
  sources: [...shared, ...chunkSources, "ci/src/implementation/installed-cli.ts"],
  needs:
    target.platform === "darwin"
      ? [signedInstall(target.name)]
      : [runtimeStage(target.name), cliExecutable(target.name)],
  values: { analytics: analyticsValue() },
  outputs: (version) => [
    { path: archiveName(version, target), role: "release-asset", kind: "file" },
  ],
  writesSourceTree: false,
  build: (context) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const version = context.version ?? (yield* context.fail("no version"));
      const install = path.join(context.scratch, "install");
      if (target.platform === "darwin")
        yield* copyTree(path.join(context.product(signedInstall(target.name)), "install"), install);
      else
        yield* assembleUnversioned(
          path.join(context.product(runtimeStage(target.name)), "stage"),
          path.join(context.product(cliExecutable(target.name)), target.executable),
          install,
          target,
        );
      yield* stampInstall(install, target, version);
      const packed = path.join(context.scratch, "packed");
      yield* fs.makeDirectory(packed);
      yield* packArchive(context, install, packed);
      yield* fs.rename(
        path.join(packed, archiveName(version, target)),
        path.join(context.out, archiveName(version, target)),
      );
    }).pipe(failure(context)),
  check: (context) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fs = yield* FileSystem.FileSystem;
      const version = context.version ?? (yield* context.fail("no version"));
      const unpacked = path.join(context.scratch, "unpacked");
      yield* fs.makeDirectory(unpacked);
      yield* context.run("tar", [
        "-xzf",
        path.join(context.files, archiveName(version, target)),
        "-C",
        unpacked,
      ]);
      const install = path.join(unpacked, "package");
      const scan = yield* scanNatives(install, target);
      if (scan.foreign.length > 0)
        return yield* context.fail(
          `${archiveName(version, target)} holds other platforms' binaries: ${scan.foreign.slice(0, 20).join(", ")}`,
        );
      const required = [
        target.executable,
        "runtime/release.json",
        "runtime/node_modules/playwright/package.json",
        "runtime/node_modules/playwright-core/package.json",
        "runtime/git",
        `packages/telemetry/dist/collector/executor-collector${target.platform === "win32" ? ".exe" : ""}`,
        "packages/telemetry/dist/viewer/index.html",
        "apps/local/web/dist/client",
        "runtime-packages.txt",
        "licenses",
      ];
      for (const file of required)
        if (!(yield* fs.exists(path.join(install, file))))
          return yield* context.fail(`${archiveName(version, target)} lacks ${file}`);
      const facts: Record<string, string> = {
        "native binaries": String(scan.natives),
        formats: JSON.stringify(scan.byFormat),
      };
      if (!runsHere(target)) return { ...facts, run: "not run: another platform" };
      yield* context.run("node", [path.join(context.root, browserCheck), install]);
      const reported = yield* runInstalled(context, install, target, ["--version"]);
      if (reported !== `executor v${version}`)
        return yield* context.fail(`The unpacked executable reported ${JSON.stringify(reported)}`);
      const attacked = yield* runInstalled(context, install, target, ["--version"], {
        BUN_OPTIONS: "--print=process.exit(7)",
        BUN_BE_BUN: "1",
        NODE_PATH: context.scratch,
      });
      if (attacked !== `executor v${version}`)
        return yield* context.fail(
          `BUN_OPTIONS/BUN_BE_BUN changed the executable's behaviour: ${attacked}`,
        );
      const { loaded, problems } = yield* installedCli(path.join(install, target.executable));
      if (problems.length > 0)
        return yield* context.fail(
          `${archiveName(version, target)} fails when its executable runs on this ${target.name} machine: ${problems.slice(0, 5).join("; ")}${problems.length > 5 ? ` and ${problems.length - 5} more` : ""}`,
        );
      const archive = path.join(context.files, archiveName(version, target));
      const script = yield* installWithScript(context, archive, version);
      const launcher = yield* installWithLauncher(context, archive, version, target);
      return {
        ...facts,
        "--version through a symlink, clean HOME and PATH": reported,
        "BUN_OPTIONS and BUN_BE_BUN": "ignored",
        "chunks loaded on demand, each by its own process": String(loaded),
        "serve, stopped and started again with its keys in the OS key store": "same keys",
        "install.sh from a mirror, then executor --version": script,
        "npm launcher from a local server, then executor --version": launcher,
      };
    }).pipe(failure(context)),
});

const mirror = (context: CheckContext, archive: string, version: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "executor-mirror-" });
    const release = path.join(root, `executor@${version}`);
    yield* fs.makeDirectory(release);
    yield* fs.copyFile(archive, path.join(release, path.basename(archive)));
    const digest = createHash("sha256")
      .update(yield* fs.readFile(archive))
      .digest("hex");
    yield* fs.writeFileString(
      path.join(release, "SHA256SUMS"),
      `${digest}  ./${path.basename(archive)}\n`,
    );
    return { root, digest };
  });

const installWithScript = (context: CheckContext, archive: string, version: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const served = yield* mirror(context, archive, version);
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "executor-home-" });
    const environment = { HOME: home, PATH: "/usr/bin:/bin", LANG: "C" };
    yield* context.run("sh", [path.join(context.root, "apps/docs/public/install.sh"), version], {
      env: { ...environment, EXECUTOR_DOWNLOAD_URL: `file://${served.root}` },
      extendEnv: false,
    });
    const reported = (yield* context.capture(
      path.join(home, ".local/bin/executor"),
      ["--version"],
      {
        env: environment,
        extendEnv: false,
      },
    )).trim();
    if (reported !== `executor v${version}`)
      return yield* context.fail(
        `After install.sh, executor --version printed ${JSON.stringify(reported)}`,
      );
    return reported;
  }).pipe(Effect.scoped);

const installWithLauncher = (
  context: CheckContext,
  archive: string,
  version: string,
  target: Target,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
    const served = yield* mirror(context, archive, version);
    const package_ = yield* fs.makeTempDirectoryScoped({ prefix: "executor-launcher-" });
    yield* writeLauncher(context.root, package_, version, { [target.name]: served.digest });
    yield* context.run("npm", ["pack", "--ignore-scripts"], { cwd: package_ });
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "executor-home-" });
    const prefix = path.join(home, "npm-global");
    const node = path.dirname(process.execPath);
    const environment = { HOME: home, PATH: `${path.join(prefix, "bin")}:${node}:/usr/bin:/bin` };
    yield* context.run(
      "npm",
      [
        "install",
        "--global",
        "--prefix",
        prefix,
        "--ignore-scripts",
        "--offline",
        path.join(package_, `executor-${version}.tgz`),
      ],
      { env: { ...environment, npm_config_cache: path.join(home, ".npm") }, extendEnv: false },
    );
    const server = yield* processes.spawn(
      ChildProcess.make("python3", ["-u", "-m", "http.server", "--bind", "127.0.0.1", "0"], {
        cwd: served.root,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "ignore",
      }),
    );
    const announced = yield* server.stdout.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.filter((line) => line.includes(" port ")),
      Stream.take(1),
      Stream.runCollect,
    );
    const port = /port (\d+)/u.exec([...announced].join(""))?.[1];
    if (port === undefined) return yield* context.fail("The local release server did not start");
    const reported = (yield* context.capture(path.join(prefix, "bin/executor"), ["--version"], {
      env: { ...environment, EXECUTOR_DOWNLOAD_URL: `http://127.0.0.1:${port}` },
      extendEnv: false,
    })).trim();
    if (!reported.endsWith(`executor v${version}`))
      return yield* context.fail(
        `Through the npm launcher, executor --version printed ${JSON.stringify(reported)}`,
      );
    return reported.split("\n").at(-1) ?? reported;
  }).pipe(Effect.scoped);

export const runInstalled = (
  context: CheckContext,
  install: string,
  target: Target,
  args: ReadonlyArray<string>,
  extra: Readonly<Record<string, string>> = {},
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "executor-home-" });
    const links = path.join(home, "bin");
    yield* fs.makeDirectory(links);
    yield* fs.symlink(path.join(install, target.executable), path.join(links, "executor"));
    return (yield* context.capture(path.join(links, "executor"), args, {
      env: { HOME: home, PATH: "/usr/bin:/bin", ...extra },
      extendEnv: false,
    })).trim();
  }).pipe(Effect.scoped);

export const cliRecipes: ReadonlyArray<Recipe> = targets.flatMap((target) => [
  stageRecipe(target),
  executableRecipe(target),
  archiveRecipe(target),
]);

const executor1Files = ["executor-1.mjs", "executor-1-service.mjs", "executor-1.json"] as const;

export const launcherRecipe: Recipe = {
  id: npmLauncher,
  target: "neutral",
  versioned: true,
  needsSigning: false,
  buildsOn: ["linux", "darwin"],
  sources: [
    ...shared,
    "apps/cli/launcher/npm-launcher.mjs",
    ...executor1Files.map((file) => `apps/cli/launcher/${file}`),
    "scripts/releases/README.md",
    "apps/cli/LICENSE",
    "apps/cli/package.json",
  ],
  needs: targets.map((target) => cliArchive(target.name)),
  fetchesNeeds: false,
  values: {},
  outputs: (version) => [{ path: `executor-${version}.tgz`, role: "npm-package", kind: "file" }],
  writesSourceTree: false,
  build: (context) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const version = context.version ?? (yield* context.fail("no version"));
      const runtimes: Record<string, string> = {};
      for (const target of targets) {
        const file = context
          .record(cliArchive(target.name))
          .files.find((entry) => entry.path === archiveName(version, target));
        if (file === undefined || file.kind !== "file")
          return yield* context.fail(
            `${cliArchive(target.name)} records no ${archiveName(version, target)}`,
          );
        runtimes[target.name] = file.sha256;
      }
      const directory = path.join(context.scratch, "launcher");
      yield* writeLauncher(context.root, directory, version, runtimes);
      yield* context.run("npm", ["pack", "--ignore-scripts"], { cwd: directory });
      yield* fs.rename(
        path.join(directory, `executor-${version}.tgz`),
        path.join(context.out, `executor-${version}.tgz`),
      );
    }).pipe(failure(context)),
  check: noCheck,
};

export const writeLauncher = (
  root: string,
  directory: string,
  version: string,
  runtimes: Readonly<Record<string, string>>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const manifest = Schema.decodeUnknownSync(
      Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
    )(yield* fs.readFileString(path.join(root, "apps/cli/package.json")));
    yield* fs.makeDirectory(path.join(directory, "bin"), { recursive: true });
    yield* fs.writeFileString(
      path.join(directory, "package.json"),
      JSON.stringify(
        {
          ...manifest,
          version,
          private: false,
          bin: { executor: "bin.mjs" },
          files: [
            "bin.mjs",
            ...executor1Files,
            "bin/executor",
            "bin/package.json",
            "README.md",
            "LICENSE",
          ],
          publishConfig: { access: "public", tag: version.includes("-beta.") ? "beta" : "latest" },
          runtimes,
        },
        null,
        2,
      ),
    );
    yield* fs.copyFile(
      path.join(root, "apps/cli/launcher/npm-launcher.mjs"),
      path.join(directory, "bin.mjs"),
    );
    yield* fs.chmod(path.join(directory, "bin.mjs"), 0o755);
    for (const file of executor1Files)
      yield* fs.copyFile(path.join(root, "apps/cli/launcher", file), path.join(directory, file));
    yield* fs.writeFileString(
      path.join(directory, "bin/package.json"),
      `${JSON.stringify({ type: "commonjs" })}\n`,
    );
    yield* fs.writeFileString(
      path.join(directory, "bin/executor"),
      `#!/usr/bin/env node\nimport("../bin.mjs");\n`,
    );
    yield* fs.chmod(path.join(directory, "bin/executor"), 0o755);
    yield* fs.copyFile(
      path.join(root, "scripts/releases/README.md"),
      path.join(directory, "README.md"),
    );
    yield* fs.copyFile(path.join(root, "apps/cli/LICENSE"), path.join(directory, "LICENSE"));
  });
