import { bundleWorkerdHost } from "@executor-js/sdk/node/build";
import { appsPackage, hostModules } from "@executor-js/apps-host/node/build";
import type { Module } from "@alchemy.run/cloudflare-runtime/core";
import { Effect, FileSystem, Path, Schema } from "effect";
import { build, type Plugin } from "esbuild";
import { createRequire } from "node:module";
import { cp, lstat, readFile } from "node:fs/promises";
import { release } from "./config.ts";

const Manifest = Schema.Struct({
  name: Schema.String,
  version: Schema.optional(Schema.String),
  os: Schema.optional(Schema.Array(Schema.String)),
  cpu: Schema.optional(Schema.Array(Schema.String)),
  libc: Schema.optional(Schema.Array(Schema.String)),
  dependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  optionalDependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});

const installedPackages = [
  "ws",
  "@electric-sql/pglite",
  "workerd",
  "sharp",
  "@napi-rs/keyring",
  "typescript",
] as const;

const keptGit = (platform: string): ReadonlyArray<RegExp> =>
  platform === "win32"
    ? [
        /^LICENSE\.txt$/u,
        /^cmd\/git\.exe$/u,
        /^mingw64\/bin\/(git\.exe|libiconv-2\.dll|libintl-8\.dll|libpcre2-8-0\.dll|libwinpthread-1\.dll|zlib1\.dll)$/u,
        /^mingw64\/libexec\/git-core\/git-http-backend\.exe$/u,
        /^mingw64\/share\/git-core\/templates\//u,
        /^mingw64\/share\/licenses\//u,
      ]
    : [
        /^bin\/git$/u,
        /^libexec\/git-core\/(git|git-http-backend)$/u,
        /^share\/git-core\/templates\//u,
      ];

const pruneGit = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const kept = keptGit(process.platform);
    const prune = (current: string): Effect.Effect<boolean, never, FileSystem.FileSystem> =>
      Effect.gen(function* () {
        let empty = true;
        for (const name of yield* fs.readDirectory(current)) {
          const file = path.join(current, name);
          const relative = path.relative(directory, file).split(path.sep).join("/");
          const info = yield* Effect.tryPromise(() => lstat(file));
          if (info.isDirectory()) {
            if (yield* prune(file)) yield* fs.remove(file, { recursive: true });
            else empty = false;
          } else if (
            kept.some((pattern) => pattern.test(relative)) ||
            (info.isSymbolicLink() && (yield* fs.readLink(file)) === "git")
          )
            empty = false;
          else yield* fs.remove(file);
        }
        return empty;
      }).pipe(Effect.orDie);
    yield* prune(directory);
  });

const sourcePlugin = (root: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const embedded = (modules: ReadonlyArray<Module>) =>
      modules.map((module) => {
        const content =
          module.type === "Wasm"
            ? `Buffer.from(${JSON.stringify(Buffer.from(module.content).toString("base64"))}, "base64")`
            : JSON.stringify(module.content);
        return `{name:${JSON.stringify(module.name)},type:${JSON.stringify(module.type)},content:${content}}`;
      });
    const prepared = embedded(yield* bundleWorkerdHost);
    const appsHostModules = embedded(yield* hostModules.pipe(Effect.orDie));
    const appsHostPackage = JSON.stringify(yield* appsPackage.pipe(Effect.orDie));
    const plugin: Plugin = {
      name: "local-runtime-resources",
      setup(builder) {
        builder.onResolve({ filter: /^jsonc-parser$/ }, (args) =>
          builder.resolve("jsonc-parser/lib/esm/main.js", {
            kind: args.kind,
            resolveDir: args.resolveDir,
          }),
        );
        builder.onLoad(
          { filter: /apps-host[/\\]src[/\\]node[/\\]page-build-development\.ts$/ },
          (args) => ({
            contents:
              'import { Effect } from "effect";\nexport { sandboxedPageBuilder as hostPageBuilder } from "./page-build-sandboxed.ts";\nexport const refuseUnsandboxedInReleasedBuild = Effect.void;',
            loader: "ts",
            resolveDir: path.dirname(args.path),
          }),
        );
        builder.onLoad(
          { filter: /sdk[/\\]src[/\\]implementation[/\\]workerd-bundle\.ts$/ },
          () => ({
            contents: `import { Effect } from "effect"; export const workerdHostModules = Effect.succeed([${prepared.join(",")}]);`,
            loader: "js",
            resolveDir: path.join(root, "packages/sdk"),
          }),
        );
        builder.onLoad({ filter: /apps-host[/\\]src[/\\]node[/\\]host-modules\.ts$/ }, () => ({
          contents: `import { Effect } from "effect"; import { fileURLToPath } from "node:url"; export const hostModules = Effect.succeed([${appsHostModules.join(",")}]); export const appsPackage = Effect.succeed(${appsHostPackage}); export const shippedVendor = Effect.succeed(fileURLToPath(new URL("../packages/apps-host/vendor/", import.meta.url)));`,
          loader: "js",
          resolveDir: path.join(root, "packages/apps-host"),
        }));
        builder.onLoad(
          {
            filter:
              /(?:server[/\\]src[/\\]implementation[/\\]web|telemetry[/\\]src[/\\]local)\.ts$/,
          },
          async (args) => {
            const relative = path.relative(root, args.path).split(path.sep).join("/");
            return {
              contents: (await readFile(args.path, "utf8")).replaceAll(
                "import.meta.url",
                `new URL(${JSON.stringify(`../${relative}`)}, import.meta.url).href`,
              ),
              loader: "ts",
              resolveDir: path.dirname(args.path),
            };
          },
        );
      },
    };
    return plugin;
  });

const UNSANDBOXED_PAGE_BUILD = "executor-unsandboxed-page-build";

const refuseUnsandboxedPageBuilds = (root: string, outputs: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    for (const output of outputs) {
      if (!/\.m?js$/u.test(output)) continue;
      const text = yield* fs.readFileString(path.resolve(root, output)).pipe(Effect.orDie);
      if (text.includes(UNSANDBOXED_PAGE_BUILD))
        return yield* Effect.die(
          new Error(
            `${output} contains the unsandboxed page builder. A released build must never build an app's page outside a sandbox: page-build-development.ts is replaced by the release plugin, so something imports it another way.`,
          ),
        );
    }
  });

const standaloneBanner = [
  'import { createRequire as __runtimeRequire } from "node:module";',
  'import { pathToFileURL as __runtimeUrl } from "node:url";',
  'import { dirname as __runtimeDir, join as __runtimeJoin } from "node:path";',
  'import { realpathSync as __runtimeRealPath } from "node:fs";',
  "const __executorRoot = __runtimeDir(__runtimeRealPath(process.execPath));",
  'const __filename = __runtimeJoin(__executorRoot, "runtime", "cli.mjs");',
  "const __dirname = __runtimeDir(__filename);",
  "const __executorModuleUrl = __runtimeUrl(__filename).href;",
  "const __executorRequire = __runtimeRequire(__filename);",
  "const require = __executorRequire;",
  "const __executorResolve = (specifier) => __runtimeUrl(Bun.resolveSync(specifier, __dirname)).href;",
].join(" ");

export interface StandaloneRelease {
  readonly version: string;
  readonly analytics: { readonly key: string; readonly host: string } | undefined;
}

export const bundleStandaloneRuntime = (
  root: string,
  outfile: string,
  constants: StandaloneRelease,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const plugin = yield* sourcePlugin(root);
    const alchemy = yield* fs.realPath(
      path.join(
        path.dirname(
          createRequire(path.join(root, "packages/sdk/package.json")).resolve(
            "@alchemy.run/cloudflare-runtime/package.json",
          ),
        ),
      ),
    );
    const workers = yield* internalWorkers(alchemy);
    const installed: Plugin = {
      name: "standalone-install",
      setup(builder) {
        const names = new RegExp(
          `^(?:${installedPackages.map((name) => name.replace("/", "\\/")).join("|")})$`,
        );
        builder.onResolve({ filter: names }, (args) => ({
          path: args.path,
          namespace: "installed-package",
        }));
        builder.onLoad({ filter: /.*/, namespace: "installed-package" }, (args) => ({
          contents: `module.exports = __executorRequire(${JSON.stringify(args.path)});`,
          loader: "js",
        }));
        builder.onLoad(
          {
            filter:
              /cloudflare-runtime[/\\]dist[/\\]core[/\\]node[/\\]internal[/\\]internal-worker\.mjs$/,
          },
          () => ({
            contents: [
              "const workers = {",
              ...workers.map(
                ({ specifier, file }) =>
                  `  ${JSON.stringify(specifier)}: () => import(${JSON.stringify(file)}),`,
              ),
              "};",
              "export const loadInternalWorker = (specifier) => {",
              "  const load = workers[specifier];",
              '  if (load === undefined) return Promise.reject(new Error("Unknown internal Worker " + specifier));',
              "  return load();",
              "};",
            ].join("\n"),
            loader: "js",
          }),
        );
      },
    };
    const bundled = yield* Effect.tryPromise(() =>
      build({
        absWorkingDir: root,
        entryPoints: ["scripts/releases/standalone-entry.ts"],
        outfile,
        bundle: true,
        format: "esm",
        platform: "node",
        target: "esnext",
        minify: true,
        keepNames: true,
        legalComments: "external",
        metafile: true,
        define: {
          "process.env.EXECUTOR_DESKTOP_DEV": '"0"',
          "import.meta.url": "__executorModuleUrl",
          "import.meta.resolve": "__executorResolve",
          executorRelease: JSON.stringify(constants),
        },
        external: ["bun", "bun:*"],
        banner: { js: standaloneBanner },
        plugins: [installed, plugin],
      }),
    );
    yield* refuseUnsandboxedPageBuilds(root, Object.keys(bundled.metafile.outputs));
    const loaders = Object.keys(bundled.metafile.inputs).filter((input) =>
      /internal[/\\]internal-worker\.mjs$/.test(input),
    );
    if (loaders.length !== 1)
      return yield* Effect.die(
        new Error(`Expected one internal Worker loader in the bundle, found ${loaders.length}`),
      );
    return bundled.metafile;
  });

const internalWorkers = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const manifest = yield* fs
      .readFileString(path.join(directory, "package.json"))
      .pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(
            Schema.fromJsonString(
              Schema.Struct({ imports: Schema.Record(Schema.String, Schema.String) }),
            ),
          ),
        ),
      );
    const workers: Array<{ readonly specifier: string; readonly file: string }> = [];
    for (const [pattern, target] of Object.entries(manifest.imports)) {
      const match = /^(#[^*]+\/)\*$/.exec(pattern);
      const files = /^\.\/(.+\/)\*\.mjs$/.exec(target);
      if (match === null || files === null)
        return yield* Effect.die(new Error(`Unexpected Alchemy package import ${pattern}`));
      const base = path.join(directory, files[1] ?? "");
      if (!(yield* fs.exists(base))) continue;
      for (const file of yield* fs.readDirectory(base, { recursive: true }))
        if (file.endsWith(".mjs"))
          workers.push({
            specifier: `${match[1]}${file.slice(0, -".mjs".length).split(path.sep).join("/")}`,
            file: path.join(base, file),
          });
    }
    return workers;
  });

export const bundleLocalRuntime = (root: string, stage: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const readManifest = (directory: string) =>
      fs
        .readFileString(path.join(directory, "package.json"))
        .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Manifest))));
    const resolvePackage = (name: string, from: string) =>
      Effect.gen(function* () {
        const resolve = createRequire(path.join(from, "package.json"));
        for (const modules of resolve.resolve.paths(name) ?? []) {
          const directory = path.join(modules, name);
          if (yield* fs.exists(path.join(directory, "package.json")))
            return yield* fs.realPath(directory);
        }
        return undefined;
      });
    const requiredPackage = (name: string, from: string) =>
      resolvePackage(name, from).pipe(
        Effect.flatMap((directory) =>
          directory === undefined
            ? Effect.die(new Error(`Missing runtime dependency ${name} from ${from}`))
            : Effect.succeed(directory),
        ),
      );
    const plugin = yield* sourcePlugin(root);
    const output = path.join(stage, "runtime");
    const bundled = yield* Effect.tryPromise(() =>
      build({
        absWorkingDir: root,
        entryPoints: { cli: "apps/local/server/src/bin.ts" },
        outdir: output,
        outExtension: { ".js": ".mjs" },
        bundle: true,
        splitting: true,
        format: "esm",
        platform: "node",
        target: "node24",
        minify: true,
        keepNames: true,
        sourcemap: "external",
        sourcesContent: false,
        legalComments: "external",
        metafile: true,
        define: { "process.env.EXECUTOR_DESKTOP_DEV": '"0"' },
        external: ["bun", "bun:*", ...installedPackages],
        banner: {
          js: 'import { createRequire as __runtimeRequire } from "node:module"; import { fileURLToPath as __runtimeFile } from "node:url"; import { dirname as __runtimeDir } from "node:path"; const require = __runtimeRequire(import.meta.url); const __filename = __runtimeFile(import.meta.url); const __dirname = __runtimeDir(__filename);',
        },
        plugins: [plugin],
      }),
    );
    yield* refuseUnsandboxedPageBuilds(root, Object.keys(bundled.metafile.outputs));
    yield* fs.writeFileString(
      path.join(stage, "../runtime-meta.json"),
      JSON.stringify(bundled.metafile),
    );
    const dependencies: Record<string, string> = {};
    const licenseDirectories = new Set<string>();
    const copied = new Map<string, string>();
    const supported = (values: readonly string[] | undefined, current: string) =>
      values === undefined ||
      (!values.includes(`!${current}`) &&
        (values.includes(current) || values.every((value) => value.startsWith("!"))));
    const copyPackage = (directory: string): Effect.Effect<void, never, FileSystem.FileSystem> =>
      Effect.gen(function* () {
        const pkg = yield* readManifest(directory);
        if (
          !supported(pkg.os, process.platform) ||
          !supported(pkg.cpu, process.arch) ||
          !supported(pkg.libc, "glibc")
        )
          return;
        if (pkg.version === undefined)
          return yield* Effect.die(new Error(`Missing package version: ${directory}`));
        const previous = copied.get(pkg.name);
        if (previous !== undefined) {
          if (previous !== directory)
            return yield* Effect.die(new Error(`Conflicting runtime dependency: ${pkg.name}`));
          return;
        }
        copied.set(pkg.name, directory);
        dependencies[pkg.name] = pkg.version;
        licenseDirectories.add(directory);
        const destination = path.join(stage, "node_modules", pkg.name);
        yield* fs.makeDirectory(destination, { recursive: true });
        for (const file of yield* fs.readDirectory(directory)) {
          if (file !== "node_modules")
            yield* Effect.tryPromise(() =>
              cp(path.join(directory, file), path.join(destination, file), {
                recursive: true,
                verbatimSymlinks: true,
              }),
            );
        }
        for (const name of Object.keys(pkg.dependencies ?? {})) {
          if (pkg.optionalDependencies?.[name] !== undefined) continue;
          yield* copyPackage(yield* requiredPackage(name, directory));
        }
        for (const name of Object.keys(pkg.optionalDependencies ?? {})) {
          const optional = yield* resolvePackage(name, directory);
          if (optional !== undefined) yield* copyPackage(optional);
        }
      }).pipe(Effect.orDie);
    const sdk = path.join(root, "packages/sdk");
    const alchemy = yield* requiredPackage("@alchemy.run/cloudflare-runtime", sdk);
    const codemode = yield* requiredPackage(
      "@opencode-ai/codemode",
      path.join(root, "packages/mcp"),
    );
    for (const [name, owner] of [
      ["ws", sdk],
      ["workerd", alchemy],
      ["sharp", alchemy],
      ["@electric-sql/pglite", yield* requiredPackage("@effect/sql-pglite", sdk)],
      ["@napi-rs/keyring", root],
      ["typescript", codemode],
      ["dugite", root],
    ] as const) {
      yield* copyPackage(yield* requiredPackage(name, owner));
    }
    yield* pruneGit(path.join(stage, "node_modules/dugite/git"));
    const materializeLinks = (
      directory: string,
    ): Effect.Effect<void, never, FileSystem.FileSystem> =>
      Effect.gen(function* () {
        for (const name of yield* fs.readDirectory(directory)) {
          const file = path.join(directory, name);
          const info = yield* Effect.tryPromise(() => lstat(file));
          if (info.isDirectory()) {
            yield* materializeLinks(file);
            continue;
          }
          if (!info.isSymbolicLink()) continue;
          const target = yield* fs.realPath(file);
          if (!target.startsWith(stage + path.sep))
            return yield* Effect.die(new Error(`Runtime resource escapes the package: ${file}`));
          const git = path.join(stage, "node_modules/dugite/git") + path.sep;
          const relative = path.relative(path.dirname(file), target).split(path.sep).join("/");
          yield* fs.remove(file);
          if (
            file.startsWith(git) &&
            path.basename(target) === "git" &&
            /^git-[a-z0-9-]+$/.test(name)
          ) {
            yield* fs.writeFileString(
              file,
              `#!/bin/sh\nexec "\${0%/*}/${relative}" ${JSON.stringify(name.slice(4))} "$@"\n`,
            );
            yield* fs.chmod(file, 0o755);
          } else {
            yield* fs.copyFile(target, file);
          }
        }
      }).pipe(Effect.orDie);
    yield* materializeLinks(path.join(stage, "node_modules"));
    if (process.platform === "win32") {
      const workerd = yield* Effect.try(() =>
        createRequire(path.join(stage, "package.json"))("workerd"),
      ).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.Struct({ default: Schema.String }))));
      if (!workerd.default.startsWith(stage + path.sep))
        return yield* Effect.die(new Error("Workerd executable escapes the staged runtime"));
      yield* fs.copyFile(
        path.join(root, "scripts/releases/workerd.exe.manifest"),
        `${workerd.default}.manifest`,
      );
    }
    if (process.platform !== "win32") {
      const executable = path.join(stage, "node_modules/workerd/bin/workerd");
      yield* fs.writeFileString(
        executable,
        `#!/usr/bin/env node
const { spawnSync } = require("node:child_process");
const workerd = require("../lib/main.js").default;
const result = spawnSync(workerd, process.argv.slice(2), { stdio: "inherit" });
if (result.error) throw result.error;
if (result.signal) process.kill(process.pid, result.signal);
else process.exitCode = result.status ?? 1;
`,
      );
      yield* fs.chmod(executable, 0o755);
    }
    yield* fs.copy(path.join(alchemy, "dist/core/workers"), path.join(stage, "alchemy-workers"));
    yield* fs.copy(
      path.join(root, "apps/local/web/dist/client"),
      path.join(stage, "apps/local/web/dist/client"),
    );
    const telemetry = path.join(root, "packages/telemetry/dist");
    const collectorName =
      process.platform === "win32" ? "executor-collector.exe" : "executor-collector";
    const stagedCollector = path.join(stage, "packages/telemetry/dist/collector", collectorName);
    yield* fs.makeDirectory(path.dirname(stagedCollector), { recursive: true });
    yield* fs.copyFile(path.join(telemetry, "collector", collectorName), stagedCollector);
    if (process.platform !== "win32") yield* fs.chmod(stagedCollector, 0o755);
    for (const file of ["index.html", "assets"])
      yield* fs.copy(
        path.join(telemetry, "viewer", file),
        path.join(stage, "packages/telemetry/dist/viewer", file),
      );
    for (const [directory, name] of [
      [output, "runtime"],
      [path.join(stage, "packages/telemetry/dist/viewer"), "viewer"],
    ] as const) {
      for (const file of yield* fs.readDirectory(directory, { recursive: true })) {
        if (!file.endsWith(".map")) continue;
        const destination = path.join(stage, "../debug", name, file);
        yield* fs.makeDirectory(path.dirname(destination), { recursive: true });
        yield* fs.rename(path.join(directory, file), destination);
      }
    }
    for (const [name, directory, resource, published] of [
      ["@executor-js/app-templates", path.join(root, "packages/app-templates"), "executor", false],
      ["apps", path.join(root, "packages/apps/dist"), "framework-reference.json", true],
    ] as const) {
      const destination = published
        ? path.join(stage, "node_modules", name)
        : path.join(output, "node_modules", name);
      yield* fs.makeDirectory(destination, { recursive: true });
      yield* fs.copy(path.join(directory, resource), path.join(destination, resource));
      const pkg = Schema.decodeUnknownSync(
        Schema.fromJsonString(
          Schema.Struct({
            exports: Schema.Record(Schema.String, Schema.Unknown),
            version: Schema.optional(Schema.String),
          }),
        ),
      )(yield* fs.readFileString(path.join(directory, "package.json")));
      const version = pkg.version ?? release.version;
      yield* fs.writeFileString(
        path.join(destination, "package.json"),
        JSON.stringify({ name, version, exports: pkg.exports }),
      );
      if (published) dependencies[name] = version;
      licenseDirectories.add(directory);
    }
    for (const input of Object.keys(bundled.metafile.inputs)) {
      if (input.startsWith("(disabled):")) continue;
      const absolute = path.resolve(root, input).split(path.sep).join("/");
      const boundary = absolute.lastIndexOf("/node_modules/");
      if (boundary < 0) continue;
      const parts = absolute.slice(boundary + 14).split("/");
      licenseDirectories.add(
        path.join(
          absolute.slice(0, boundary),
          "node_modules",
          ...parts.slice(0, parts[0]?.startsWith("@") ? 2 : 1),
        ),
      );
    }
    const visited = new Set<string>();
    const collectNotices = (directory: string): Effect.Effect<void, never, FileSystem.FileSystem> =>
      Effect.gen(function* () {
        if (visited.has(directory)) return;
        visited.add(directory);
        licenseDirectories.add(directory);
        const pkg = yield* readManifest(directory);
        for (const name of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) {
          const dependency = yield* resolvePackage(name, directory);
          if (dependency !== undefined) yield* collectNotices(dependency);
        }
      }).pipe(Effect.orDie);
    yield* collectNotices(sdk);
    const inventory: string[] = [];
    for (const directory of licenseDirectories) {
      const pkg = yield* readManifest(directory);
      const identity = `${pkg.name}@${pkg.version ?? "workspace"}`;
      inventory.push(identity);
      const destination = path.join(stage, "licenses", identity.replaceAll("/", "__"));
      yield* fs.makeDirectory(destination, { recursive: true });
      for (const name of yield* fs.readDirectory(directory))
        if (/^(licen[sc]e|notice|copying|copyright|third.party)([._-]|$)/i.test(name))
          yield* fs.copy(path.join(directory, name), path.join(destination, name), {
            overwrite: true,
          });
    }
    yield* fs.copy(
      path.join(telemetry, "collector/NOTICE"),
      path.join(stage, "licenses/executor-collector/NOTICE"),
    );
    yield* fs.copy(path.join(telemetry, "collector/licenses"), path.join(stage, "licenses"), {
      overwrite: true,
    });
    inventory.push("executor-collector");
    for (const line of (yield* fs.readFileString(
      path.join(telemetry, "collector/cargo-packages.txt"),
    )).split("\n"))
      if (line !== "") inventory.push(`cargo:${line}`);
    yield* fs.copy(path.join(telemetry, "viewer/licenses"), path.join(stage, "licenses"), {
      overwrite: true,
    });
    for (const line of (yield* fs.readFileString(
      path.join(telemetry, "viewer/runtime-packages.txt"),
    )).split("\n"))
      if (line !== "") inventory.push(line);
    yield* fs.writeFileString(
      path.join(stage, "runtime-packages.txt"),
      [...new Set(inventory)].sort().join("\n") + "\n",
    );
    return dependencies;
  });
