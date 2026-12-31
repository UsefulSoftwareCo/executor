import { createRequire } from "node:module";
import { basename, relative, resolve } from "node:path";
import { cp, lstat, readFile, writeFile } from "node:fs/promises";
import { bundleWorkerdHost } from "@executor-js/sdk/node/build";
import { appsPackage, hostModules } from "@executor-js/apps-host/node/build";
import type { Module } from "@alchemy.run/cloudflare-runtime/core";
import { Effect, FileSystem, Path, Schema } from "effect";
import { build, type Metafile, type Plugin } from "esbuild";
import {
  engineModule,
  readAtStart,
  serverModule,
  standaloneEntry,
  startProblem,
} from "../cli-start.ts";
import { matchesPatterns } from "../inputs.ts";
import { installedPackage, onDemand } from "../on-demand-names.ts";
import { copyTree } from "../store-local.ts";
import type { Target } from "../targets.ts";

const Manifest = Schema.Struct({
  name: Schema.String,
  version: Schema.optional(Schema.String),
  os: Schema.optional(Schema.Array(Schema.String)),
  cpu: Schema.optional(Schema.Array(Schema.String)),
  libc: Schema.optional(Schema.Array(Schema.String)),
  dependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  optionalDependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});

const Exports = Schema.Struct({
  name: Schema.optional(Schema.String),
  exports: Schema.Record(Schema.String, Schema.Unknown),
  version: Schema.optional(Schema.String),
});

export const installedPackages = [
  "playwright-core",
  "ws",
  "@electric-sql/pglite",
  "workerd",
  "sharp",
  "@napi-rs/keyring",
  "typescript",
] as const;

export const keptGit = (platform: Target["platform"]): ReadonlyArray<RegExp> =>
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

const failed = (reason: string) => Effect.die(new Error(reason));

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
        return yield* failed(
          `${output} contains the unsandboxed page builder. A released build must never build an app's page outside a sandbox: page-build-development.ts is replaced by the release plugin, so something imports it another way.`,
        );
    }
  });

const standaloneBanner = [
  'import { createRequire as __runtimeRequire } from "node:module";',
  'import { pathToFileURL as __runtimeUrl } from "node:url";',
  'import { dirname as __runtimeDir, join as __runtimeJoin } from "node:path";',
  'import { realpathSync as __runtimeRealPath } from "node:fs";',
  'const __executorRoot = (globalThis[Symbol.for("executor.root")] ??= __runtimeDir(__runtimeRealPath(process.execPath)));',
  'const __filename = __runtimeJoin(__executorRoot, "runtime", "cli.mjs");',
  "const __dirname = __runtimeDir(__filename);",
  "const __executorModuleUrl = __runtimeUrl(__filename).href;",
  "const __executorRequire = __runtimeRequire(__filename);",
  "const require = __executorRequire;",
  "const __executorResolve = (specifier) => __runtimeUrl(Bun.resolveSync(specifier, __dirname)).href;",
].join(" ");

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
      const match = /^(#[^*]+\/)\*$/u.exec(pattern);
      const files = /^\.\/(.+\/)\*\.mjs$/u.exec(target);
      if (match === null || files === null)
        return yield* failed(`Unexpected Alchemy package import ${pattern}`);
      const base = path.join(directory, files[1] ?? "");
      if (!(yield* fs.exists(base))) continue;
      for (const file of (yield* fs.readDirectory(base, { recursive: true })).toSorted())
        if (file.endsWith(".mjs"))
          workers.push({
            specifier: `${match[1]}${file.slice(0, -".mjs".length).split(path.sep).join("/")}`,
            file: path.join(base, file),
          });
    }
    return workers;
  });

const alchemyRuntime = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    return yield* fs.realPath(
      path.dirname(
        createRequire(path.join(root, "packages/sdk/package.json")).resolve(
          "@alchemy.run/cloudflare-runtime/package.json",
        ),
      ),
    );
  });

export const uncoveredInputs = (
  metafile: Pick<Metafile, "inputs">,
  sources: ReadonlyArray<string>,
  placed: ReadonlyArray<string>,
) =>
  Object.keys(metafile.inputs)
    .filter((input) => !input.includes(":"))
    .filter((input) => !input.split("/").includes("node_modules"))
    .filter((input) => !placed.some((prefix) => input.startsWith(prefix)))
    .filter((input) => !matchesPatterns(sources, input));

// external: with splitting, esbuild gives an import() of CommonJS code only `default` (evanw/esbuild#3245, #4377); a module that exports `then` makes import() answer with the names an unsplit bundle has.
export const importsKeepTheirNames = (root: string): Plugin => ({
  name: "imports-keep-their-names",
  setup(builder) {
    builder.initialOptions.metafile = true;
    builder.onResolve({ filter: /.*/ }, async ({ path, kind, pluginData, ...from }) => {
      if (kind !== "dynamic-import" || pluginData === onDemand) return undefined;
      if (Object.keys(from.with).length > 0)
        return {
          errors: [
            {
              text: `The released CLI cannot load ${JSON.stringify(path)} with import attributes (with { ... }) on demand. Import it without them, or read the file.`,
            },
          ],
        };
      const found = await builder.resolve(path, { ...from, kind, pluginData: onDemand });
      if (found.namespace === onDemand) return found;
      if (found.external || found.errors.length > 0) return undefined;
      const module = found.namespace === "file" ? `./${relative(root, found.path)}` : found.path;
      return { path: `${module}.mjs`, namespace: onDemand, pluginData: module };
    });
    builder.onLoad({ filter: /.*/, namespace: onDemand }, ({ pluginData }) => ({
      contents: `import * as names from ${JSON.stringify(pluginData)}; export const then = (resolve) => resolve(names);`,
      resolveDir: root,
      loader: "js",
    }));
    builder.onEnd(async ({ metafile }) => {
      const started = Object.values(builder.initialOptions.entryPoints ?? {});
      const outputs = Object.entries(metafile?.outputs ?? {});
      const computed = outputs.flatMap(([, { entryPoint = "" }]) =>
        entryPoint === "" || entryPoint.startsWith(`${onDemand}:`) || started.includes(entryPoint)
          ? []
          : [entryPoint],
      );
      // external: Bun 1.4 turns a chunk's import() of itself into a call of a wrapper that it never writes; loaded by its own address, the chunk is found and Bun leaves the import alone.
      for (const [file, { imports }] of outputs)
        if (imports.some(({ path }) => path === file)) {
          const code = await readFile(resolve(root, file), "utf8");
          await writeFile(
            resolve(root, file),
            code.replaceAll(`import("./${basename(file)}")`, "import(import.meta.url)"),
          );
        }
      return {
        errors: computed.map((module) => ({
          text: `The released CLI cannot load ${module} by a computed path: import() would answer without the names of a CommonJS module. Write each path out in full.`,
        })),
      };
    });
  },
});

export const bundleStandalone = (root: string, output: string, web = "apps/local/web/dist") =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const plugin = yield* sourcePlugin(root);
    const workers = yield* internalWorkers(yield* alchemyRuntime(root));
    const installed: Plugin = {
      name: "standalone-install",
      setup(builder) {
        const names = new RegExp(
          `^(?:${installedPackages.map((name) => name.replace("/", "\\/")).join("|")})$`,
        );
        builder.onResolve({ filter: /^@executor-js\/local-web\/server$/ }, () => ({
          path: path.resolve(root, web, "server/server.js"),
        }));
        builder.onResolve({ filter: names }, (args) => ({
          path: args.path,
          namespace: installedPackage,
        }));
        builder.onLoad({ filter: /.*/, namespace: installedPackage }, (args) => ({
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
        entryPoints: { cli: standaloneEntry },
        outdir: output,
        outExtension: { ".js": ".mjs" },
        bundle: true,
        splitting: true,
        format: "esm",
        platform: "node",
        target: "esnext",
        minify: true,
        keepNames: true,
        legalComments: "external",
        metafile: true,
        logLevel: "error",
        define: {
          "process.env.EXECUTOR_DESKTOP_DEV": '"0"',
          "import.meta.url": "__executorModuleUrl",
          "import.meta.resolve": "__executorResolve",
        },
        external: ["bun", "bun:*"],
        banner: { js: standaloneBanner },
        plugins: [importsKeepTheirNames(root), installed, plugin],
      }),
    ).pipe(Effect.orDie);
    yield* refuseUnsandboxedPageBuilds(root, Object.keys(bundled.metafile.outputs));
    const early = startProblem(readAtStart(bundled.metafile.outputs, standaloneEntry).modules, [
      serverModule,
      engineModule,
    ]);
    if (early !== undefined) return yield* failed(early);
    const loaders = Object.keys(bundled.metafile.inputs).filter((input) =>
      /internal[/\\]internal-worker\.mjs$/u.test(input),
    );
    if (loaders.length !== 1)
      return yield* failed(
        `Expected one internal Worker loader in the bundle, found ${loaders.length}`,
      );
    return bundled.metafile;
  });

export const bundleNodeRuntime = (root: string, output: string) =>
  Effect.gen(function* () {
    const plugin = yield* sourcePlugin(root);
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
        logLevel: "error",
        define: { "process.env.EXECUTOR_DESKTOP_DEV": '"0"' },
        external: ["bun", "bun:*", ...installedPackages],
        banner: {
          js: 'import { createRequire as __runtimeRequire } from "node:module"; import { fileURLToPath as __runtimeFile } from "node:url"; import { dirname as __runtimeDir } from "node:path"; const require = __runtimeRequire(import.meta.url); const __filename = __runtimeFile(import.meta.url); const __dirname = __runtimeDir(__filename);',
        },
        plugins: [plugin],
      }),
    ).pipe(Effect.orDie);
    yield* refuseUnsandboxedPageBuilds(root, Object.keys(bundled.metafile.outputs));
    return bundled.metafile;
  });

const supported = (values: ReadonlyArray<string> | undefined, current: string) =>
  values === undefined ||
  (!values.includes(`!${current}`) &&
    (values.includes(current) || values.every((value) => value.startsWith("!"))));

export const nativePackages = (target: Target) => [
  `@cloudflare/workerd-${target.platform === "win32" ? "windows" : target.platform}-${target.arch === "x64" ? "64" : "arm64"}`,
  `@napi-rs/keyring-${target.platform}-${target.arch}${target.platform === "linux" ? "-gnu" : target.platform === "win32" ? "-msvc" : ""}`,
  `@img/sharp-${target.platform}-${target.arch}`,
];

export const templatesManifest = "runtime/node_modules/@executor-js/app-templates/package.json";

export const stampTemplatesManifest = (install: string, version: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = path.join(install, templatesManifest);
    const pkg = Schema.decodeUnknownSync(Schema.fromJsonString(Exports))(
      yield* fs.readFileString(file),
    );
    yield* fs.writeFileString(
      file,
      JSON.stringify({ name: pkg.name, version: pkg.version ?? version, exports: pkg.exports }),
    );
  });

const frameworkFiles = ["framework-reference.json", "runtime.json"];

export const stageFramework = (framework: string, stage: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const destination = path.join(stage, "node_modules/apps");
    yield* fs.makeDirectory(destination, { recursive: true });
    for (const file of frameworkFiles)
      yield* fs.copyFile(path.join(framework, file), path.join(destination, file));
    const { exports, version } = Schema.decodeUnknownSync(Schema.fromJsonString(Exports))(
      yield* fs.readFileString(path.join(framework, "package.json")),
    );
    yield* fs.writeFileString(
      path.join(destination, "package.json"),
      JSON.stringify({ name: "apps", version, exports, files: frameworkFiles }),
    );
    return version;
  });

export interface StageInputs {
  readonly root: string;
  readonly stage: string;
  readonly target: Target;
  readonly nodeRuntime: string;
  readonly nodeMetafile: string;
  readonly git: string;
  readonly collector: string;
  readonly viewer: string;
  readonly web: string;
  readonly framework: string;
}

export const stageRuntime = (inputs: StageInputs) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { root, stage, target } = inputs;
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
            ? failed(`Missing runtime dependency ${name} from ${from}`)
            : Effect.succeed(directory),
        ),
      );
    yield* fs.makeDirectory(stage, { recursive: true });
    yield* fs.copy(inputs.nodeRuntime, path.join(stage, "runtime"));
    const metafile = yield* fs
      .readFileString(inputs.nodeMetafile)
      .pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(
            Schema.fromJsonString(
              Schema.Struct({ inputs: Schema.Record(Schema.String, Schema.Unknown) }),
            ),
          ),
        ),
      );
    const dependencies: Record<string, string> = {};
    const licenseDirectories = new Set<string>();
    const copied = new Map<string, string>();
    const copyPackage = (directory: string): Effect.Effect<void, never, FileSystem.FileSystem> =>
      Effect.gen(function* () {
        const pkg = yield* readManifest(directory);
        if (
          !supported(pkg.os, target.platform) ||
          !supported(pkg.cpu, target.arch) ||
          !supported(pkg.libc, "glibc")
        )
          return;
        if (pkg.version === undefined)
          return yield* failed(`Missing package version: ${directory}`);
        const previous = copied.get(pkg.name);
        if (previous !== undefined) {
          if (previous !== directory)
            return yield* failed(`Conflicting runtime dependency: ${pkg.name}`);
          return;
        }
        copied.set(pkg.name, directory);
        dependencies[pkg.name] = pkg.version;
        licenseDirectories.add(directory);
        const destination = path.join(stage, "node_modules", pkg.name);
        yield* fs.makeDirectory(destination, { recursive: true });
        for (const file of (yield* fs.readDirectory(directory)).toSorted()) {
          if (file === "node_modules") continue;
          if (pkg.name === "dugite" && file === "git") continue;
          yield* Effect.tryPromise(() =>
            cp(path.join(directory, file), path.join(destination, file), {
              recursive: true,
              verbatimSymlinks: true,
            }),
          );
        }
        for (const name of Object.keys(pkg.dependencies ?? {}).toSorted()) {
          if (pkg.optionalDependencies?.[name] !== undefined) continue;
          yield* copyPackage(yield* requiredPackage(name, directory));
        }
        for (const name of Object.keys(pkg.optionalDependencies ?? {}).toSorted()) {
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
      ["playwright-core", path.join(root, "packages/browser")],
      ["ws", sdk],
      ["workerd", alchemy],
      ["sharp", alchemy],
      ["@electric-sql/pglite", yield* requiredPackage("@effect/sql-pglite", sdk)],
      ["@napi-rs/keyring", root],
      ["typescript", codemode],
      ["dugite", root],
    ] as const)
      yield* copyPackage(yield* requiredPackage(name, owner));
    for (const name of nativePackages(target))
      if (!copied.has(name))
        return yield* failed(
          `${name} is not installed; run bun install --frozen-lockfile --os='*' --cpu='*' so every target's native packages are present.`,
        );
    yield* copyTree(inputs.git, path.join(stage, "node_modules/dugite/git"));
    const materializeLinks = (
      directory: string,
    ): Effect.Effect<void, never, FileSystem.FileSystem> =>
      Effect.gen(function* () {
        for (const name of (yield* fs.readDirectory(directory)).toSorted()) {
          const file = path.join(directory, name);
          const info = yield* Effect.tryPromise(() => lstat(file));
          if (info.isDirectory()) {
            yield* materializeLinks(file);
            continue;
          }
          if (!info.isSymbolicLink()) continue;
          const resolved = yield* fs.realPath(file);
          const realStage = yield* fs.realPath(stage);
          if (!resolved.startsWith(realStage + path.sep))
            return yield* failed(`Runtime resource escapes the package: ${file}`);
          const git = path.join(stage, "node_modules/dugite/git") + path.sep;
          const relative = path
            .relative(yield* fs.realPath(path.dirname(file)), resolved)
            .split(path.sep)
            .join("/");
          yield* fs.remove(file);
          if (
            file.startsWith(git) &&
            path.basename(resolved) === "git" &&
            /^git-[a-z0-9-]+$/u.test(name)
          ) {
            yield* fs.writeFileString(
              file,
              `#!/bin/sh\nexec "\${0%/*}/${relative}" ${JSON.stringify(name.slice(4))} "$@"\n`,
            );
            yield* fs.chmod(file, 0o755);
          } else yield* fs.copyFile(resolved, file);
        }
      }).pipe(Effect.orDie);
    yield* materializeLinks(path.join(stage, "node_modules"));
    if (target.platform === "win32")
      yield* fs.copyFile(
        path.join(root, "scripts/releases/workerd.exe.manifest"),
        path.join(stage, "node_modules/@cloudflare/workerd-windows-64/bin/workerd.exe.manifest"),
      );
    {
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
    yield* fs.copy(path.join(inputs.web, "client"), path.join(stage, "apps/local/web/dist/client"));
    const collectorName =
      target.platform === "win32" ? "executor-collector.exe" : "executor-collector";
    const stagedCollector = path.join(stage, "packages/telemetry/dist/collector", collectorName);
    yield* fs.makeDirectory(path.dirname(stagedCollector), { recursive: true });
    yield* fs.copyFile(path.join(inputs.collector, collectorName), stagedCollector);
    if (target.platform !== "win32") yield* fs.chmod(stagedCollector, 0o755);
    const viewer = path.join(stage, "packages/telemetry/dist/viewer");
    for (const file of ["index.html", "assets"])
      yield* fs.copy(path.join(inputs.viewer, file), path.join(viewer, file));
    for (const file of (yield* fs.readDirectory(viewer, { recursive: true })).toSorted())
      if (file.endsWith(".map")) yield* fs.remove(path.join(viewer, file));
    const frameworkVersion = yield* stageFramework(inputs.framework, stage);
    if (frameworkVersion !== undefined) dependencies.apps = frameworkVersion;
    licenseDirectories.add(inputs.framework);
    const templates = path.join(root, "packages/app-templates");
    const stagedTemplates = path.join(stage, "runtime/node_modules/@executor-js/app-templates");
    yield* fs.makeDirectory(stagedTemplates, { recursive: true });
    yield* fs.copy(path.join(templates, "executor"), path.join(stagedTemplates, "executor"));
    const templatesManifest = Schema.decodeUnknownSync(Schema.fromJsonString(Exports))(
      yield* fs.readFileString(path.join(templates, "package.json")),
    );
    yield* fs.writeFileString(
      path.join(stagedTemplates, "package.json"),
      JSON.stringify({
        name: "@executor-js/app-templates",
        version: templatesManifest.version,
        exports: templatesManifest.exports,
      }),
    );
    licenseDirectories.add(templates);
    for (const input of Object.keys(metafile.inputs)) {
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
        for (const name of Object.keys({
          ...pkg.dependencies,
          ...pkg.optionalDependencies,
        }).toSorted()) {
          const dependency = yield* resolvePackage(name, directory);
          if (dependency !== undefined) yield* collectNotices(dependency);
        }
      }).pipe(Effect.orDie);
    yield* collectNotices(sdk);
    const inventory: Array<string> = [];
    for (const directory of [...licenseDirectories].toSorted()) {
      const pkg = yield* readManifest(directory);
      const identity = `${pkg.name}@${pkg.version ?? "workspace"}`;
      inventory.push(identity);
      const destination = path.join(stage, "licenses", identity.replaceAll("/", "__"));
      yield* fs.makeDirectory(destination, { recursive: true });
      for (const name of (yield* fs.readDirectory(directory)).toSorted())
        if (/^(licen[sc]e|notice|copying|copyright|third.party)([._-]|$)/iu.test(name))
          yield* fs.copy(path.join(directory, name), path.join(destination, name), {
            overwrite: true,
          });
    }
    yield* fs.copy(
      path.join(inputs.collector, "NOTICE"),
      path.join(stage, "licenses/executor-collector/NOTICE"),
    );
    yield* fs.copy(path.join(inputs.collector, "licenses"), path.join(stage, "licenses"), {
      overwrite: true,
    });
    inventory.push("executor-collector");
    for (const line of (yield* fs.readFileString(
      path.join(inputs.collector, "cargo-packages.txt"),
    )).split("\n"))
      if (line !== "") inventory.push(`cargo:${line}`);
    yield* fs.copy(path.join(inputs.viewer, "licenses"), path.join(stage, "licenses"), {
      overwrite: true,
    });
    for (const line of (yield* fs.readFileString(
      path.join(inputs.viewer, "runtime-packages.txt"),
    )).split("\n"))
      if (line !== "") inventory.push(line);
    yield* fs.writeFileString(
      path.join(stage, "runtime-packages.txt"),
      [...new Set(inventory)].toSorted().join("\n") + "\n",
    );
    yield* fs.copy(path.join(root, "scripts/releases/licenses"), path.join(stage, "licenses"), {
      overwrite: true,
    });
    for (const file of ["runtime-env.mjs", "compile-cache.mjs", "README.md"])
      yield* fs.copyFile(path.join(root, "scripts/releases", file), path.join(stage, file));
    yield* fs.copyFile(path.join(root, "apps/cli/LICENSE"), path.join(stage, "LICENSE"));
    return Object.fromEntries(Object.entries(dependencies).toSorted());
  });
