import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { Effect, FileSystem, Path, Schema } from "effect";
import { parse } from "yaml";
import { channelOf } from "../../contracts/release-channels.ts";
import { UpdateFiles, updateDetail, type PlatformTarget } from "../../contracts/products.ts";
import { multiPlatformPrebuild, scanNatives } from "../binaries.ts";

import { treeDigest } from "../engine.ts";
import { failure, noCheck, type BuildContext, type Output, type Recipe } from "../recipe.ts";
import { copyTree } from "../store-local.ts";
import { pins, productId, targets, type Target } from "../targets.ts";
import { cloudOrigin, repository, runtimeStage, writeReleaseIdentity } from "./cli.ts";
import { desktopEntries, desktopShell } from "./js.ts";
import { launcherStub } from "./stub.ts";
import { nodeDist } from "./natives.ts";
import { stampTemplatesManifest } from "./runtime.ts";
import { feedUrl } from "../destination.ts";

const recipeFile = "ci/src/implementation/recipes/desktop.ts";

export const desktop = (name: PlatformTarget) => productId("desktop", name);

export const desktopApp = {
  appId: "com.usefulsoftware.executor.v2",
  productName: "Executor 2",
  artifactPrefix: "executor-desktop",
  executableName: "executor-v2",
} as const;

export const releaseChannel = channelOf;

export const updateFile = (target: Target, channel: string) => {
  const name = `executor-v2-${channel}`;
  if (target.platform === "darwin") return `${name}-mac.yml`;
  if (target.platform === "win32") return `${name}.yml`;
  return target.arch === "x64" ? `${name}-linux.yml` : `${name}-linux-${target.arch}.yml`;
};

export const installerNames = (
  version: string,
  target: Target,
):
  | { readonly appImage: string; readonly deb: string }
  | { readonly installer: string; readonly blockmap: string }
  | { readonly app: string } => {
  const prefix = `${desktopApp.artifactPrefix}-${version}`;
  switch (target.platform) {
    case "linux":
      return {
        appImage: `${prefix}-linux-${target.arch === "x64" ? "x86_64" : "arm64"}.AppImage`,
        deb: `${prefix}-linux-${target.arch === "x64" ? "amd64" : "arm64"}.deb`,
      };
    case "win32":
      return { installer: `${prefix}-win-x64.exe`, blockmap: `${prefix}-win-x64.exe.blockmap` };
    case "darwin":
      return { app: `${desktopApp.productName}.app` };
  }
};

const outputsFor =
  (target: Target) =>
  (version: string): ReadonlyArray<Output> => {
    const names = installerNames(version, target);
    if ("appImage" in names)
      return [
        { path: names.appImage, role: "release-asset", kind: "file" },
        { path: names.deb, role: "release-asset", kind: "file" },
      ];
    if ("installer" in names)
      return [
        { path: names.installer, role: "release-asset", kind: "file" },
        { path: names.blockmap, role: "release-asset", kind: "file" },
      ];
    return [{ path: names.app, role: "intermediate", kind: "tree" }];
  };

const UpdateInfo = Schema.Struct({ version: Schema.String, files: UpdateFiles });

const readUpdateFiles = (context: BuildContext, file: string, version: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const info = Schema.decodeUnknownSync(UpdateInfo)(parse(yield* fs.readFileString(file)));
    if (info.version !== version) return yield* context.fail(`${file} describes ${info.version}`);
    return JSON.stringify(info.files);
  });

const Dependencies = Schema.Record(Schema.String, Schema.String);

const stageDesktop = (context: BuildContext, target: Target, version: string, stage: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const runtime = path.join(stage, "runtime");
    const staged = context.product(runtimeStage(target.name));
    yield* copyTree(path.join(staged, "stage"), runtime);
    yield* copyTree(
      path.join(context.product(nodeDist(target.name)), "node"),
      path.join(runtime, "node"),
    );
    yield* stampTemplatesManifest(runtime, version);
    yield* writeReleaseIdentity(path.join(runtime, "runtime"), version);
    const dependencies = Schema.decodeUnknownSync(Schema.fromJsonString(Dependencies))(
      yield* fs.readFileString(path.join(staged, "dependencies.json")),
    );
    yield* fs.writeFileString(
      path.join(runtime, "package.json"),
      JSON.stringify(
        {
          name: "executor",
          version: `${version}-${target.platform}-${target.arch}`,
          private: false,
          type: "module",
          description: "Executor native runtime",
          license: "MIT",
          repository: { type: "git", url: `https://github.com/${repository}.git` },
          publishConfig: {
            access: "public",
            tag: `${releaseChannel(version)}-${target.platform}-${target.arch}`,
          },
          os: [target.platform],
          cpu: [target.arch],
          files: [
            "bin.mjs",
            "runtime-env.mjs",
            "compile-cache.mjs",
            "apps",
            "packages",
            "licenses",
            "runtime",
            "alchemy-workers",
            "runtime-packages.txt",
            "README.md",
            "LICENSE",
          ],
          dependencies,
          bundledDependencies: Object.keys(dependencies),
          imports: { "#cloudflare-runtime-core-worker/*": "./alchemy-workers/*.mjs" },
        },
        null,
        2,
      ),
    );
    const digest = yield* treeDigest(runtime);
    yield* fs.writeFileString(
      path.join(runtime, "desktop-runtime.json"),
      JSON.stringify({ version, build: digest.sha256.slice(0, 12) }),
    );
    yield* fs.copyFile(
      path.join(context.root, "apps/local/desktop/assets/icon.png"),
      path.join(stage, "icon.png"),
    );
    yield* fs.chmod(path.join(stage, "icon.png"), 0o644);
    for (const entry of desktopEntries)
      yield* fs.copyFile(
        path.join(context.product(desktopShell), "shell", entry),
        path.join(stage, entry),
      );
    yield* fs.writeFileString(
      path.join(stage, "package.json"),
      JSON.stringify({
        name: desktopApp.executableName,
        version,
        private: true,
        main: "main.cjs",
        description: "Executor desktop",
        homepage: cloudOrigin,
        author: { name: "Useful Software", email: "rhys@executor.sh" },
        license: "MIT",
      }),
    );
    return digest.sha256.slice(0, 12);
  });

const ElectronVersion = Schema.Struct({
  devDependencies: Schema.Struct({ electron: Schema.String }),
});

const builderConfig = (
  context: BuildContext,
  target: Target,
  version: string,
  stage: string,
  artifacts: string,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const electron = Schema.decodeUnknownSync(Schema.fromJsonString(ElectronVersion))(
      yield* fs.readFileString(path.join(context.root, "apps/local/desktop/package.json")),
    );
    const usage = Schema.decodeUnknownSync(
      Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
    )(
      yield* fs.readFileString(
        path.join(context.root, "apps/local/desktop/assets/mac-usage-descriptions.json"),
      ),
    );
    const runtime = path.join(stage, "runtime");
    return {
      appId: desktopApp.appId,
      productName: desktopApp.productName,
      icon: path.join(stage, "icon.png"),
      electronVersion: electron.devDependencies.electron,
      asar: true,
      npmRebuild: false,
      files: [...desktopEntries, "package.json"],
      protocols: [{ name: "Executor apps", schemes: ["executor"] }],
      extraResources: [
        { from: runtime, to: "runtime" },
        { from: path.join(runtime, "node_modules"), to: "runtime/node_modules" },
        ...(target.platform === "darwin"
          ? [
              {
                from: path.join(context.product(launcherStub), "launcher-stub"),
                to: "launcher-stub",
              },
            ]
          : []),
      ],
      directories: { output: artifacts },
      artifactName: `${desktopApp.artifactPrefix}-` + "${version}-${os}-${arch}.${ext}",
      mac: {
        category: "public.app-category.developer-tools",
        target: ["dmg", "zip"],
        extendInfo: usage,
        identity: null,
      },
      dmg: { sign: false, writeUpdateInfo: false },
      win: { target: ["nsis"] },
      nsis: { include: path.join(context.root, "scripts/releases/desktop-uninstall.nsh") },
      linux: {
        executableName: desktopApp.executableName,
        category: "Development",
        target: ["AppImage", "deb"],
      },
      publish: {
        provider: "generic",
        url: feedUrl(),
        channel: `executor-v2-${releaseChannel(version)}`,
      },
    };
  });

const unpackedDirectory = (artifacts: string, target: Target) => {
  if (target.platform === "darwin")
    return `${artifacts}/mac${target.arch === "arm64" ? "-arm64" : ""}/${desktopApp.productName}.app`;
  if (target.platform === "win32") return `${artifacts}/win-unpacked`;
  return `${artifacts}/linux${target.arch === "arm64" ? "-arm64" : ""}-unpacked`;
};

const resourcesOf = (unpacked: string, target: Target) =>
  target.platform === "darwin" ? `${unpacked}/Contents/Resources` : `${unpacked}/resources`;

const desktopRecipe = (target: Target): Recipe => ({
  id: desktop(target.name),
  target: target.name,
  versioned: true,
  needsSigning: target.platform === "darwin",
  buildsOn: target.platform === "darwin" ? ["linux", "darwin"] : ["linux"],
  sources: [
    recipeFile,
    "apps/local/desktop/package.json",
    "apps/local/desktop/assets/**",
    "scripts/releases/desktop-uninstall.nsh",
  ],
  needs: [
    runtimeStage(target.name),
    nodeDist(target.name),
    desktopShell,
    ...(target.platform === "darwin" ? [launcherStub] : []),
  ],
  values:
    target.platform === "win32"
      ? { builder: pins.wineImage, feed: feedUrl() }
      : { feed: feedUrl() },
  outputs: outputsFor(target),
  writesSourceTree: false,
  build: (context) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const version = context.version ?? (yield* context.fail("no version"));
      const stage = path.join(context.scratch, "desktop");
      const artifacts = path.join(context.scratch, "artifacts");
      yield* fs.makeDirectory(stage);
      const build = yield* stageDesktop(context, target, version, stage);
      const config = yield* builderConfig(context, target, version, stage, artifacts);
      yield* fs.writeFileString(
        path.join(stage, "electron-builder.json"),
        JSON.stringify(config, null, 2),
      );
      const platformFlag =
        target.platform === "darwin" ? "--mac" : target.platform === "win32" ? "--win" : "--linux";
      const builder = path.join(
        context.root,
        "apps/local/desktop/node_modules/.bin/electron-builder",
      );
      const args = [
        platformFlag,
        `--${target.electronArch}`,
        "--projectDir",
        stage,
        "--config",
        path.join(stage, "electron-builder.json"),
        "--publish",
        "never",
        ...(target.platform === "darwin" ? ["--dir"] : []),
      ];
      const env = {
        SOURCE_DATE_EPOCH: pins.sourceDateEpoch,
        XZ_DEFAULTS: "-T0",
        CSC_IDENTITY_AUTO_DISCOVERY: "false",
        ELECTRON_CACHE: path.join(homedir(), ".cache/electron"),
        ELECTRON_BUILDER_CACHE: path.join(homedir(), ".cache/electron-builder"),
      };
      yield* fs.makeDirectory(env.ELECTRON_CACHE, { recursive: true });
      yield* fs.makeDirectory(env.ELECTRON_BUILDER_CACHE, { recursive: true });
      if (target.platform === "win32") {
        const user = (yield* context.capture("id", ["-u"])).trim();
        const group = (yield* context.capture("id", ["-g"])).trim();
        const home = path.join(context.scratch, "home");
        yield* fs.makeDirectory(home);
        const mounts = [
          context.root,
          context.scratch,
          env.ELECTRON_CACHE,
          env.ELECTRON_BUILDER_CACHE,
          context.product(runtimeStage(target.name)),
        ];
        yield* context.run("docker", [
          "run",
          "--rm",
          "--user",
          `${user}:${group}`,
          ...Object.entries({ ...env, HOME: home }).flatMap(([name, value]) => [
            "-e",
            `${name}=${value}`,
          ]),
          ...[...new Set(mounts)].flatMap((mount) => ["-v", `${mount}:${mount}`]),
          "-w",
          path.join(context.root, "apps/local/desktop"),
          pins.wineImage,
          "node",
          builder,
          ...args,
        ]);
      } else
        yield* context.run(builder, args, {
          cwd: path.join(context.root, "apps/local/desktop"),
          env,
        });
      const unpacked = unpackedDirectory(artifacts, target);
      const resources = resourcesOf(unpacked, target);
      const updateConfig = path.join(resources, "app-update.yml");
      if (target.platform === "darwin")
        yield* fs.writeFileString(
          updateConfig,
          [
            "provider: generic",
            `url: ${feedUrl()}`,
            `channel: executor-v2-${releaseChannel(version)}`,
            `updaterCacheDirName: ${desktopApp.executableName}-updater`,
            "",
          ].join("\n"),
        );
      if (target.platform !== "linux" && !(yield* fs.exists(updateConfig)))
        return yield* context.fail(
          `The ${target.name} app has no app-update.yml, so it would never update`,
        );
      const facts = yield* inspectApp(context, target, version, resources, unpacked);
      const update =
        target.platform === "darwin"
          ? {}
          : {
              [updateDetail]: yield* readUpdateFiles(
                context,
                path.join(artifacts, updateFile(target, releaseChannel(version))),
                version,
              ),
            };
      for (const output of outputsFor(target)(version))
        yield* copyTree(
          output.kind === "tree" ? unpacked : path.join(artifacts, output.path),
          path.join(context.out, output.path),
        );
      return { ...facts, ...update, "runtime build": build };
    }).pipe(failure(context)),
  check: noCheck,
});

const RuntimeBuild = Schema.Struct({ version: Schema.String, build: Schema.String });

const inspectApp = (
  context: BuildContext,
  target: Target,
  version: string,
  resources: string,
  unpacked: string,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const scan = yield* scanNatives(
      unpacked,
      target,
      (relative, native) =>
        multiPlatformPrebuild(relative) ||
        (target.platform === "win32" &&
          relative === "resources/elevate.exe" &&
          native.format === "pe"),
    );
    if (scan.foreign.length > 0)
      return yield* context.fail(
        `The ${target.name} app holds other platforms' binaries: ${scan.foreign.slice(0, 20).join(", ")}`,
      );
    const runtime = path.join(resources, "runtime");
    const recorded = Schema.decodeUnknownSync(Schema.fromJsonString(RuntimeBuild))(
      yield* fs.readFileString(path.join(runtime, "desktop-runtime.json")),
    );
    if (recorded.version !== version)
      return yield* context.fail(`desktop-runtime.json names ${recorded.version}`);
    for (const required of [
      `node/${target.platform === "win32" ? "node.exe" : "node"}`,
      `packages/telemetry/dist/collector/executor-collector${target.platform === "win32" ? ".exe" : ""}`,
      "node_modules/dugite/git",
      "runtime/release.json",
      "bin.mjs",
    ])
      if (!(yield* fs.exists(path.join(runtime, required))))
        return yield* context.fail(`The app's runtime lacks ${required}`);
    const facts: Record<string, string> = {
      "app native binaries": String(scan.natives),
      "app formats": JSON.stringify(scan.byFormat),
    };
    if (target.platform !== process.platform || target.arch !== process.arch) return facts;
    const home = path.join(context.scratch, "run-home");
    yield* fs.makeDirectory(home);
    const reported = (yield* context.capture(
      path.join(runtime, "node/node"),
      [path.join(runtime, "bin.mjs"), "--version"],
      {
        env: { HOME: home, PATH: "/usr/bin:/bin" },
        extendEnv: false,
      },
    )).trim();
    if (reported !== `executor v${version}`)
      return yield* context.fail(`The app's bundled runtime reported ${JSON.stringify(reported)}`);
    return { ...facts, "bundled runtime --version with its own Node": reported };
  });

export const desktopRecipes: ReadonlyArray<Recipe> = targets.map(desktopRecipe);

export const hashText = (text: string) => createHash("sha256").update(text).digest("hex");
