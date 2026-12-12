import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { readExecutorSkills, readNewFormatReference } from "@executor-js/app-templates/executor";
import { bundleWorkerdHost, readFrameworkPackage } from "@executor-js/sdk/node/build";
import { appsPackage, hostModules } from "@executor-js/apps-host/node/build";
import { defaultHostLimits } from "@executor-js/apps-host/portable";
import { build } from "esbuild";
import { Effect, FileSystem, Path, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import {
  archivesVariable,
  checkedWorkerdArchive,
  readWorkerdPin,
  workerdAssetOf,
  workerdFromArchives,
  workerdUrlOf,
} from "./workerd-pin.ts";

const InternalWorker = Schema.Struct({
  main: Schema.String,
  modules: Schema.Record(Schema.String, Schema.String),
});
const pinnedWorkerd = (pinFile: string) =>
  Effect.gen(function* () {
    const pin = yield* Effect.promise(() => readWorkerdPin(pinFile));
    const arch = process.env.EXECUTOR_TARGET_ARCH ?? process.arch;
    const archives = process.env[archivesVariable] ?? "";
    if (archives !== "") {
      const archive = yield* Effect.tryPromise(() => workerdFromArchives(archives, pin, arch)).pipe(
        Effect.orDie,
      );
      return { release: pin.release, binary: gunzipSync(archive) };
    }
    const asset = yield* Effect.try(() => workerdAssetOf(pin, arch)).pipe(Effect.orDie);
    const url = workerdUrlOf(pin, asset);
    const archive = yield* (yield* HttpClient.HttpClient).get(url).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) => response.arrayBuffer),
      Effect.map((bytes) => new Uint8Array(bytes)),
      Effect.orDie,
    );
    yield* Effect.try(() => checkedWorkerdArchive(archive, asset, url)).pipe(Effect.orDie);
    return { release: pin.release, binary: gunzipSync(archive) };
  });

const packageRuntime = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path;
  const root = path.resolve(import.meta.dirname, "../../../..");
  const output = path.join(root, "apps/hosted/self-host/dist/workerd");
  const resolve = createRequire(path.join(root, "apps/hosted/self-host/package.json"));
  const sdkResolve = createRequire(path.join(root, "packages/sdk/package.json"));
  const alchemyRoot = path.resolve(
    sdkResolve.resolve("@alchemy.run/cloudflare-runtime/core"),
    "../../../",
  );
  const alchemyResolve = createRequire(path.join(alchemyRoot, "package.json"));
  yield* fs.remove(output, { recursive: true, force: true });
  yield* fs.makeDirectory(output, { recursive: true });
  const web = path.join(root, "apps/hosted/self-host/web/dist/client");
  const types: Readonly<Record<string, string>> = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript",
    ".mjs": "text/javascript",
    ".css": "text/css",
    ".json": "application/json",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
    ".txt": "text/plain",
  };
  const dashboard = Object.fromEntries(
    (yield* fs.readDirectory(web, { recursive: true }))
      .toSorted()
      .filter((name) => path.extname(name) !== "")
      .map((name) => [
        name.split(path.sep).join("/"),
        types[path.extname(name)] ?? "application/octet-stream",
      ]),
  );
  const skills = Object.fromEntries(
    (yield* readExecutorSkills).map((file) => [file.path, file.content]),
  );
  const newFormatReference = yield* readNewFormatReference;
  const product = yield* Effect.tryPromise(() =>
    build({
      absWorkingDir: root,
      entryPoints: ["apps/hosted/self-host/src/worker.ts"],
      outfile: path.join(output, "product.mjs"),
      bundle: true,
      format: "esm",
      platform: "browser",
      target: "es2022",
      conditions: ["workerd"],
      minify: true,
      keepNames: true,
      sourcemap: "external",
      sourcesContent: false,
      legalComments: "external",
      metafile: true,
      external: [
        "node:*",
        "cloudflare:*",
        "executor:pglite.wasm",
        "executor:initdb.wasm",
        "executor:pglite.data",
      ],
      plugins: [
        {
          name: "host-assets",
          setup(builder) {
            builder.onResolve(
              { filter: /^executor:(skills|dashboard|new-format-reference)$/ },
              (args) => ({
                path: args.path,
                namespace: "assets",
              }),
            );
            builder.onLoad({ filter: /.*/, namespace: "assets" }, (args) => ({
              contents: `export default ${JSON.stringify(
                args.path === "executor:skills"
                  ? skills
                  : args.path === "executor:new-format-reference"
                    ? newFormatReference
                    : dashboard,
              )}`,
              loader: "js",
            }));
          },
        },
        {
          name: "pglite-workerd",
          setup(builder) {
            builder.onLoad({ filter: /@electric-sql\/pglite\/dist\/.*\.js$/ }, async (args) => {
              const source = await readFile(args.path, "utf8");
              return {
                contents:
                  'import { env as __pgEnv } from "cloudflare:workers";\n' +
                  source
                    .replaceAll(
                      "import.meta.url",
                      JSON.stringify("https://pglite.invalid/pglite.js"),
                    )
                    .replaceAll(
                      "self.location.href",
                      JSON.stringify("https://pglite.invalid/pglite.js"),
                    )
                    .replaceAll("process.versions.node", "undefined")
                    .replaceAll("new WebAssembly.Module(", "__pgEnv.UNSAFE_EVAL.newWasmModule("),
                loader: "js",
              };
            });
          },
        },
      ],
    }),
  );
  yield* fs.writeFileString(
    path.join(output, "../workerd-meta.json"),
    JSON.stringify(product.metafile),
  );
  const pg = path.dirname(resolve.resolve("@electric-sql/pglite"));
  for (const file of ["pglite.wasm", "initdb.wasm", "pglite.data"])
    yield* fs.copyFile(path.join(pg, file), path.join(output, file));
  const modules = yield* bundleWorkerdHost;
  const moduleConfig: string[] = [];
  yield* fs.makeDirectory(path.join(output, "apps"), { recursive: true });
  for (const module of modules) {
    const file = `apps/${module.name}`;
    yield* fs.makeDirectory(path.dirname(path.join(output, file)), { recursive: true });
    if (module.type === "Wasm") yield* fs.writeFile(path.join(output, file), module.content);
    else
      yield* fs.writeFileString(
        path.join(output, file),
        Schema.decodeUnknownSync(Schema.String)(module.content),
      );
    const kind = module.type === "Wasm" ? "wasm" : module.type === "Json" ? "json" : "esModule";
    moduleConfig.push(`(name=${JSON.stringify(module.name)},${kind}=embed "@@RUNTIME@@/${file}")`);
  }
  const appsHostModules: string[] = [];
  yield* fs.makeDirectory(path.join(output, "apps-host"), { recursive: true });
  for (const module of yield* hostModules) {
    const file = `apps-host/${module.name}`;
    if (module.type === "Wasm") yield* fs.writeFile(path.join(output, file), module.content);
    else
      yield* fs.writeFileString(
        path.join(output, file),
        Schema.decodeUnknownSync(Schema.String)(module.content),
      );
    const kind = module.type === "Wasm" ? "wasm" : "esModule";
    appsHostModules.push(
      `(name=${JSON.stringify(module.name)},${kind}=embed "@@RUNTIME@@/${file}")`,
    );
  }
  yield* fs.writeFileString(
    path.join(output, "apps-host/apps-package.json"),
    JSON.stringify(yield* appsPackage),
  );
  const appsHostSecret = JSON.stringify(randomBytes(32).toString("hex"));
  const internal = (name: string) =>
    Effect.tryPromise(
      () =>
        import(path.join(alchemyRoot, `dist/core/workers/bindings/workflows/${name}.worker.mjs`)),
    ).pipe(Effect.flatMap(Schema.decodeUnknownEffect(InternalWorker)));
  const workflow = yield* internal("binding"),
    wrapped = yield* internal("wrapped-binding");
  const workflowModules: string[] = [];
  yield* fs.makeDirectory(path.join(output, "workflows"), { recursive: true });
  for (const [name, code] of Object.entries(workflow.modules).sort(([a], [b]) =>
    a === workflow.main ? -1 : b === workflow.main ? 1 : a.localeCompare(b),
  )) {
    const file = `workflows/${workflowModules.length}.mjs`;
    yield* fs.writeFileString(path.join(output, file), code);
    workflowModules.push(`(name=${JSON.stringify(name)},esModule=embed "@@RUNTIME@@/${file}")`);
  }
  if (Object.keys(wrapped.modules).length !== 1)
    return yield* Effect.die(new Error("Unexpected workflow extension shape"));
  yield* fs.writeFileString(
    path.join(output, "workflow-binding.mjs"),
    Schema.decodeUnknownSync(Schema.String)(wrapped.modules[wrapped.main]),
  );
  const workerd = yield* pinnedWorkerd(path.join(root, "apps/hosted/self-host/workerd.json"));
  yield* fs.writeFile(path.join(output, "workerd"), workerd.binary);
  yield* fs.chmod(path.join(output, "workerd"), 0o755);

  yield* fs.copy(web, path.join(output, "web"), { overwrite: true });

  const framework = yield* readFrameworkPackage(path.join(root, "packages/apps/dist")).pipe(
    Effect.orDie,
  );
  yield* fs.makeDirectory(path.join(output, "framework"), { recursive: true });
  yield* fs.writeFileString(
    path.join(output, "framework/framework.json"),
    JSON.stringify(framework.files),
  );

  yield* fs.writeFileString(path.join(output, "framework/version"), framework.version);

  const workflowEngines = `(className="Engine",uniqueKey="executor-app-workflows",enableSql=true)`;
  const memory = [
    "maintenanceIntervalMs=1000",
    "idleIsolateGcDelayMs=10000",
    "idleIsolateGcMode=moderate",
    "idleTaskPumpMs=30000",
    "pressureThresholdMb=@@MEMORY_PRESSURE_MB@@",
    "pressureCooldownMs=10000",
    "pressureGcBudgetMs=100",
    `tcmallocBackgroundReleaseBytesPerSecond=${8 * 1024 * 1024}`,
    "releaseMemoryAfterGc=true",
  ].join(",");
  const config = `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
 memory=(${memory}),
 v8Flags=["--expose-gc","--no-flush-liftoff-code"],
 extensions=[(modules=[(name="cloudflare-runtime:workflows-wrapped-binding",internal=true,esModule=embed "@@RUNTIME@@/workflow-binding.mjs")])],
 services=[
  (name="product",worker=(
   compatibilityDate="2026-09-01",compatibilityFlags=["nodejs_compat","no_brotli_content_encoding","enable_request_signal"],
   modules=[(name="product.mjs",esModule=embed "@@RUNTIME@@/product.mjs"),(name="executor:pglite.wasm",wasm=embed "@@RUNTIME@@/pglite.wasm"),(name="executor:initdb.wasm",wasm=embed "@@RUNTIME@@/initdb.wasm"),(name="executor:pglite.data",data=embed "@@RUNTIME@@/pglite.data")],
   bindings=[(name="PRODUCT",durableObjectNamespace="ExecutorProduct"),(name="NATIVE",service="native"),(name="BLOBS",service="builds"),(name="USER_CONTENT",service="user-content"),(name="DASHBOARD",service="dashboard"),(name="PUBLIC_FETCH",service="public"),(name="PRIVATE_FETCH",service="internet"),(name="COLLECTOR",service="collector"),(name="SELF",service=(name="product",entrypoint="SelfOrigin")),(name="APPS",service="apps"),(name="APPS_HOST",service="apps-host"),(name="APPS_HOST_DATA",service="apps-host-data"),(name="APPS_HOST_SHIPPED",service="apps-host-shipped"),(name="APPS_HOST_AUTH",text=${appsHostSecret}),(name="UNSAFE_EVAL",unsafeEval=void)],
   durableObjectNamespaces=[(className="ExecutorProduct",uniqueKey="executor-product",enableSql=true,preventEviction=true)],durableObjectStorage=(localDisk="product-data")
  )),
  (name="apps",worker=(
   compatibilityDate="2026-07-30",compatibilityFlags=["nodejs_compat","no_brotli_content_encoding"],modules=[${moduleConfig.join(",")}],
   bindings=[(name="LOADER",workerLoader=()),(name="DATA",durableObjectNamespace="AppDataSupervisor"),(name="AUTH",text="service-binding"),(name="CREDENTIAL_SECRET",fromEnvironment="EXECUTOR_CREDENTIAL_HANDLE_SECRET"),(name="APPS_PRIVATE_FETCH",json="@@APPS_PRIVATE_FETCH@@"),(name="APP_WORKERS",json="@@APP_WORKERS@@"),(name="APP_WORKER_IDLE_SECONDS",json="@@APP_WORKER_IDLE_SECONDS@@"),(name="PUBLIC_FETCH",service="public"),(name="SELF_ORIGIN",text=@@SELF_ORIGIN@@),(name="NPM_REGISTRY",text=@@NPM_REGISTRY@@),(name="APPS_FRAMEWORK_VERSION",text=@@APPS_FRAMEWORK_VERSION@@),(name="APPS_FRAMEWORK",service="framework"),(name="SELF",service=(name="product",entrypoint="SelfOrigin")),(name="HOST",service=(name="product",entrypoint="WorkflowCallbacks")),(name="RUNS",wrapped=(moduleName="cloudflare-runtime:workflows-wrapped-binding",innerBindings=[(name="binding",service=(name="workflows",entrypoint="WorkflowBinding"))]))],
   durableObjectNamespaces=[(className="AppDataSupervisor",uniqueKey="executor-app-data",enableSql=true)],durableObjectStorage=(localDisk="app-data")
  )),
  (name="apps-host",worker=(
   compatibilityDate="2026-07-30",compatibilityFlags=["nodejs_compat","enable_request_signal"],modules=[${appsHostModules.join(",")}],
   bindings=[(name="LOADER",workerLoader=()),(name="APPS",durableObjectNamespace="AppHost"),(name="WAKES",durableObjectNamespace="WakeBook"),(name="WAKE_LIMIT_PER_HOUR",json=${JSON.stringify(String(defaultHostLimits.wakesPerHour))}),(name="WAKE_SPACING_MS",json=${JSON.stringify(String(defaultHostLimits.wakeSpacingMs))}),(name="STARTS",durableObjectNamespace="StartGate"),(name="STARTS_AT_ONCE",json=${JSON.stringify(String(defaultHostLimits.startsAtOnce))}),(name="FIRST_RESPONSE_MS",json=${JSON.stringify(String(defaultHostLimits.firstResponseMs))}),(name="FIRST_RESPONSE_CEILING_MS",json=${JSON.stringify(String(defaultHostLimits.firstResponseCeilingMs))}),(name="DATABASE_BYTES_LIMIT",json=${JSON.stringify(String(defaultHostLimits.databaseBytes))}),(name="AUTH",text=${appsHostSecret}),(name="LOADER_NAMED",json="false"),(name="NPM_REGISTRY",text=@@NPM_REGISTRY@@),(name="PUBLIC_FETCH",service="public"),(name="APPS_PRIVATE_FETCH",json="@@APPS_PRIVATE_FETCH@@"),(name="APPS_ALLOWED_ORIGINS",json="@@APPS_ALLOWED_ORIGINS@@"),(name="APPS_PACKAGE",json=embed "@@RUNTIME@@/apps-host/apps-package.json"),(name="SHIPPED_VENDOR",json="@@APPS_HOST_SHIPPED_SETS@@"),(name="PAGE_VENDOR",json="@@APPS_HOST_PAGE_VENDOR@@"),(name="PAGE_MODE",json="\\"surface-then-files\\""),(name="CONTROL",service=(name="product",entrypoint="AppsHostControl"))],
   durableObjectNamespaces=[(className="AppHost",uniqueKey="executor-apps-host",enableSql=true),(className="WakeBook",uniqueKey="executor-apps-host-wakes",enableSql=true),(className="StartGate",uniqueKey="executor-apps-host-starts",enableSql=true)],durableObjectStorage=(localDisk="apps-host-objects")
  )),
  (name="workflows",worker=(
   compatibilityDate="2026-09-01",compatibilityFlags=["experimental","nodejs_compat","no_brotli_content_encoding"],modules=[${workflowModules.join(",")}],
   bindings=[(name="ENGINE",durableObjectNamespace="Engine"),(name="USER_WORKFLOW",service=(name="apps",entrypoint="AppWorkflows")),(name="BINDING_NAME",json=${JSON.stringify(JSON.stringify("executor-app-workflows"))}),(name="WORKFLOW_NAME",json=${JSON.stringify(JSON.stringify("executor-app-workflows"))})],
   durableObjectNamespaces=[${workflowEngines}],durableObjectStorage=(localDisk="workflow-data")
  )),
  (name="native",external=(address="unix:/tmp/executor-native.sock",http=())),
  (name="collector",external=(address="unix:/tmp/executor-collector.sock",http=())),
  (name="public",network=(allow=["public"],tlsOptions=(trustBrowserCas=true,trustedCertificates=[@@EXTRA_CA_CERTIFICATES@@]))),
  (name="internet",network=(allow=["public","private","local"],tlsOptions=(trustBrowserCas=true,trustedCertificates=[@@EXTRA_CA_CERTIFICATES@@]))),
  (name="dashboard",disk=(path="@@RUNTIME@@/web")),
  (name="framework",disk=(path="@@RUNTIME@@/framework")),
  (name="product-data",disk=(path="/app/data/product",writable=true,allowDotfiles=true)),
  (name="app-data",disk=(path="/app/data/workerd",writable=true,allowDotfiles=true)),
  (name="workflow-data",disk=(path="/app/data/workerd/workflows",writable=true,allowDotfiles=true)),
  (name="builds",disk=(path="/app/data/builds",writable=true)),
  (name="apps-host-data",disk=(path="/app/data/apps-host/data",writable=true,allowDotfiles=true)),
  (name="apps-host-shipped",disk=(path="@@APPS_HOST_SHIPPED@@")),
  (name="apps-host-objects",disk=(path="/app/data/apps-host/objects",writable=true,allowDotfiles=true)),
  (name="user-content",disk=(path="/app/data/user-content",writable=true))
 ],
 sockets=[(name="http",address="0.0.0.0:4400",http=(),service=@@PRODUCT_SERVICE@@)]
);
`;
  const packageDirectories = new Set<string>([pg + "/..", alchemyRoot]);
  for (const input of Object.keys(product.metafile.inputs)) {
    if (input.startsWith("(disabled):")) continue;
    const absolute = path.resolve(root, input),
      boundary = absolute.lastIndexOf("/node_modules/");
    if (boundary < 0) continue;
    const parts = absolute.slice(boundary + 14).split("/");
    packageDirectories.add(
      path.join(
        absolute.slice(0, boundary),
        "node_modules",
        ...parts.slice(0, parts[0]?.startsWith("@") ? 2 : 1),
      ),
    );
  }
  const inventory: string[] = [];
  for (const directory of packageDirectories) {
    const pkg = yield* fs
      .readFileString(path.join(directory, "package.json"))
      .pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(
            Schema.fromJsonString(Schema.Struct({ name: Schema.String, version: Schema.String })),
          ),
        ),
      );
    inventory.push(`${pkg.name}@${pkg.version}`);
    const destination = path.join(
      output,
      "licenses",
      `${pkg.name.replaceAll("/", "__")}@${pkg.version}`,
    );
    yield* fs.makeDirectory(destination, { recursive: true });
    for (const name of (yield* fs.readDirectory(directory)).toSorted())
      if (/^(licen[sc]e|notice|copying|copyright|third.party)([._-]|$)/i.test(name))
        yield* fs.copy(path.join(directory, name), path.join(destination, name));
  }
  inventory.push(`workerd@${workerd.release}`);
  const workerdNotices = path.dirname(alchemyResolve.resolve("workerd/package.json")),
    workerdLicenses = path.join(output, "licenses", `workerd@${workerd.release}`);
  yield* fs.makeDirectory(workerdLicenses, { recursive: true });
  for (const name of (yield* fs.readDirectory(workerdNotices)).toSorted())
    if (/^(licen[sc]e|notice|copying|copyright|third.party)([._-]|$)/i.test(name))
      yield* fs.copy(path.join(workerdNotices, name), path.join(workerdLicenses, name));
  yield* fs.writeFileString(
    path.join(output, "runtime-packages.txt"),
    inventory.sort().join("\n") + "\n",
  );
  yield* fs.writeFileString(path.join(output, "workerd.capnp"), config);
  const appsHostService = config.slice(
    config.indexOf('  (name="apps-host",worker=('),
    config.indexOf('  (name="workflows",worker=('),
  );
  const withoutAppsPlatform = [
    ',(name="APPS_HOST",service="apps-host")',
    ',(name="APPS_HOST_DATA",service="apps-host-data")',
    ',(name="APPS_HOST_SHIPPED",service="apps-host-shipped")',
    `,(name="APPS_HOST_AUTH",text=${appsHostSecret})`,
    appsHostService,
    '  (name="apps-host-data",disk=(path="/app/data/apps-host/data",writable=true,allowDotfiles=true)),\n',
    '  (name="apps-host-shipped",disk=(path="@@APPS_HOST_SHIPPED@@")),\n',
    ',\n  (name="apps-host-objects",disk=(path="/app/data/apps-host/objects",writable=true,allowDotfiles=true))',
  ].reduce((text, part) => {
    if (part.length === 0 || text.split(part).length !== 2)
      throw new Error(
        `The app host's part of workerd.capnp was not found exactly once: ${part.slice(0, 80)}`,
      );
    return text.replace(part, "");
  }, config);
  if (/apps-host|APPS_HOST/u.test(withoutAppsPlatform))
    throw new Error("workerd-without-apps-platform.capnp still names the app host");
  yield* fs.writeFileString(
    path.join(output, "workerd-without-apps-platform.capnp"),
    withoutAppsPlatform,
  );
  const runtimeRoot = yield* fs.realPath(output);
  const counted = new Set<string>();
  const size = (file: string): Effect.Effect<number> =>
    Effect.gen(function* () {
      const real = yield* fs.realPath(file);
      if (!real.startsWith(runtimeRoot + path.sep))
        return yield* Effect.die(new Error(`Runtime asset escapes the package: ${file}`));
      if (counted.has(real)) return 0;
      counted.add(real);
      const info = yield* fs.stat(real);
      if (info.type === "File") return Number(info.size);
      if (info.type !== "Directory")
        return yield* Effect.die(new Error(`Unsupported runtime asset: ${file}`));
      let bytes = 0;
      for (const name of yield* fs.readDirectory(real)) bytes += yield* size(path.join(real, name));
      return bytes;
    }).pipe(Effect.orDie);
  const components: Record<string, number> = {};
  for (const name of (yield* fs.readDirectory(output)).sort()) {
    components[name] = yield* size(path.join(output, name));
  }
  const payloadBytes = Object.values(components).reduce((total, bytes) => total + bytes, 0);
  const budgetBytes = 600 * 1024 * 1024;
  if (payloadBytes > budgetBytes)
    return yield* Effect.die(new Error(`Runtime payload exceeds 600 MiB: ${payloadBytes} bytes`));
  yield* fs.writeFileString(
    path.join(output, "runtime-size.json"),
    JSON.stringify(
      {
        payloadBytes,
        budgetBytes,
        components,
      },
      null,
      2,
    ),
  );
  yield* Effect.logInfo(
    `Runtime payload: ${(payloadBytes / 1024 / 1024).toFixed(1)} MiB / 600 MiB`,
  );
  yield* Effect.logInfo(`Built workerd runtime at ${output}`);
});
NodeRuntime.runMain(
  Effect.scoped(packageRuntime).pipe(Effect.provide([NodeServices.layer, FetchHttpClient.layer])),
);
