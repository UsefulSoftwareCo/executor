import * as NodeServices from "@effect/platform-node/NodeServices";
import type { WorkerProps } from "alchemy/Cloudflare";
import { Effect, FileSystem, Path } from "effect";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  attributeChunk,
  packageBytes,
  sourcePathFrom,
  writeWorkerUpload,
  type WorkerUpload,
} from "./worker-upload.ts";

export type WorkerName =
  | "api"
  | "app-data"
  | "app-pages"
  | "mcp-server"
  | "dashboard"
  | "formatter"
  | "authoring"
  | "compiler"
  | "marketing"
  | "app-cards"
  | "edge"
  | "apps-host"
  | "apps-builder"
  | "apps-capabilities"
  | "apps-control"
  | "api-apps"
  | "mcp-server-apps"
  | "app-pages-apps";

const appsPlatformUploadBudgets: Partial<Record<WorkerName, number>> = {
  "mcp-server": 3_800_000,
};

const uploadBudgets: Record<WorkerName, number> = {
  api: 6_000_000,
  "app-data": 750_000,
  "app-pages": 2_700_000,
  "mcp-server": 3_700_000,
  dashboard: 4_300_000,
  formatter: 2_500_000,
  authoring: 1_000_000,
  compiler: 1_700_000,
  marketing: 1_000_000,
  "app-cards": 900_000,
  edge: 400_000,
  "apps-host": 1_000_000,
  "apps-builder": 2_000_000,
  "apps-capabilities": 1_500_000,
  "apps-control": 5_000_000,
  "api-apps": 6_000_000,
  "mcp-server-apps": 3_800_000,
  "app-pages-apps": 2_700_000,
};

export const budgetedWorkers = Object.keys(uploadBudgets) as ReadonlyArray<WorkerName>;

export const unmeasuredBudgetedWorkers: Partial<Record<WorkerName, string>> = {
  "apps-control":
    "Bundled by alchemy deploy directly; its bindings trigger npm vendor-set publishing during stack evaluation.",
  "apps-host":
    "Bundled by alchemy deploy directly; its platform assets trigger npm vendor-set publishing during stack evaluation.",
  "apps-builder":
    "Bundled by alchemy deploy directly; its platform assets trigger npm vendor-set publishing during stack evaluation.",
  "apps-capabilities":
    "Bundled by alchemy deploy directly; its platform assets trigger npm vendor-set publishing during stack evaluation.",
};

type OutputBundle = Record<
  string,
  | {
      readonly type: "chunk";
      readonly code: string;
      readonly isEntry: boolean;
      readonly imports: ReadonlyArray<string>;
      readonly dynamicImports: ReadonlyArray<string>;
      readonly map: {
        readonly mappings: string;
        readonly sources: ReadonlyArray<string>;
      } | null;
    }
  | { readonly type: "asset"; readonly source: string | Uint8Array }
>;

export const uploadedModulesPlugin = "executor-uploaded-modules";

const uploadedModules = (worker: WorkerName, appsPlatform = false) => ({
  name: uploadedModulesPlugin,
  async generateBundle(options: { readonly dir?: string }, bundle: OutputBundle) {
    const reach = (dynamic: boolean) => {
      const reached = new Set<string>();
      const visit = (name: string) => {
        const output = bundle[name];
        if (reached.has(name) || output?.type !== "chunk") return;
        reached.add(name);
        for (const imported of [...output.imports, ...(dynamic ? output.dynamicImports : [])])
          visit(imported);
      };
      for (const [name, output] of Object.entries(bundle))
        if (output.type === "chunk" && output.isEntry) visit(name);
      return reached;
    };
    const reachable = reach(true);
    let staticBytes = 0;
    for (const name of reach(false)) {
      const output = bundle[name];
      if (output?.type === "chunk") staticBytes += Buffer.byteLength(output.code);
    }
    let bytes = 0;
    const sources = new Map<string, number>();
    const modules = new Map<string, string>();
    const digest = (contents: string | Uint8Array) =>
      createHash("sha256").update(contents).digest("hex");
    for (const [name, output] of Object.entries(bundle)) {
      if (output.type !== "chunk") {
        if (!name.endsWith(".map")) modules.set(name, digest(output.source));
        continue;
      }
      if (reachable.has(name)) {
        bytes += Buffer.byteLength(output.code);
        modules.set(name, digest(output.code));
        const unmapped = `(no source map: ${name.replace(/-[\w-]{8}\.js$/, ".js")})`;
        if (output.map === null)
          sources.set(unmapped, (sources.get(unmapped) ?? 0) + Buffer.byteLength(output.code));
        else
          attributeChunk(
            output.code,
            output.map,
            sources,
            sourcePathFrom(`${options.dir ?? "."}/${name.split("/").slice(0, -1).join("/")}`),
            unmapped,
          );
        continue;
      }
      delete bundle[name];
      delete bundle[`${name}.map`];
    }
    const upload: WorkerUpload = {
      worker,
      bytes,
      budget:
        (appsPlatform ? appsPlatformUploadBudgets[worker] : undefined) ?? uploadBudgets[worker],
      staticBytes,
      sources: Object.fromEntries([...sources].toSorted((a, b) => b[1] - a[1])),
      modules: Object.fromEntries([...modules].toSorted(([a], [b]) => a.localeCompare(b))),
    };
    await writeWorkerUpload(upload);
    if (bytes > upload.budget)
      throw new Error(
        `The ${worker} Worker uploads ${bytes} bytes of JavaScript; its budget is ${upload.budget}. ` +
          "Every uploaded module is compiled on each cold start, even one only loaded by a dynamic " +
          "import. Move rarely used code to another Worker or serve large data as static assets. " +
          "`bun run hosted:cloud:worker-sizes` shows what grew compared with main. Largest packages: " +
          `${packageBytes(upload.sources)
            .slice(0, 8)
            .map(([name, size]) => `${name} (${size})`)
            .join(", ")}.`,
      );
  },
});

const sentryArtifacts = (worker: WorkerName) => ({
  name: "executor-sentry-artifacts",
  writeBundle: (_options: unknown, bundle: OutputBundle) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const directory = yield* path.fromFileUrl(
          new URL(`../../.generated/sentry-worker/${worker}`, import.meta.url),
        );
        yield* fs.remove(directory, { recursive: true, force: true });
        yield* fs.makeDirectory(directory, { recursive: true });
        for (const [name, output] of Object.entries(bundle)) {
          if (!name.endsWith(".js") && !name.endsWith(".map")) continue;
          const target = path.join(directory, name);
          yield* fs.makeDirectory(path.dirname(target), { recursive: true });
          const contents = output.type === "chunk" ? output.code : output.source;
          if (typeof contents === "string") yield* fs.writeFileString(target, contents);
          else yield* fs.writeFile(target, contents);
        }
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
});

export const localTestModules: ReadonlyArray<readonly [passThrough: string, hook: string]> = [
  ["mcp-interaction-faults.ts", "mcp-interaction-faults-local.ts"],
];

const localTestHooks = () => {
  const directory = new URL(".", import.meta.url);
  return Object.fromEntries(
    localTestModules.map(([passThrough, hook]) => [
      fileURLToPath(new URL(passThrough, directory)),
      fileURLToPath(new URL(hook, directory)),
    ]),
  );
};

export const appsPlatformSwaps: Partial<
  Record<WorkerName, ReadonlyArray<readonly [original: string, variant: string]>>
> = {
  api: [
    ["product-services.ts", "product-services-apps.ts"],
    ["executor.ts", "executor-apps.ts"],
    ["../implementation/api.ts", "../implementation/api-apps.ts"],
    ["../main.ts", "../main-apps.ts"],
    ["../contracts/api.ts", "../contracts/api-apps.ts"],
    [
      "../../../../../packages/app-source/src/implementation/cloudflare-git.ts",
      "../../../../../packages/app-source/src/implementation/cloudflare-git-apps.ts",
    ],
  ],
  "mcp-server": [
    ["product-services.ts", "product-services-apps.ts"],
    ["executor.ts", "executor-apps.ts"],
    ["../contracts/api.ts", "../contracts/api-apps.ts"],
  ],
  "app-pages": [["served-request.ts", "served-request-apps.ts"]],
  "apps-control": [["executor.ts", "executor-apps.ts"]],
  "api-apps": [
    ["product-services.ts", "product-services-apps.ts"],
    ["executor.ts", "executor-apps.ts"],
    ["../implementation/api.ts", "../implementation/api-apps.ts"],
    ["../contracts/api.ts", "../contracts/api-apps.ts"],
    [
      "../../../../../packages/app-source/src/implementation/cloudflare-git.ts",
      "../../../../../packages/app-source/src/implementation/cloudflare-git-apps.ts",
    ],
  ],
  "mcp-server-apps": [
    ["product-services.ts", "product-services-apps.ts"],
    ["executor.ts", "executor-apps.ts"],
    ["../contracts/api.ts", "../contracts/api-apps.ts"],
  ],
  "app-pages-apps": [["served-request.ts", "served-request-apps.ts"]],
  authoring: [
    ["../../.generated/executor-authoring.json", "../../.generated/executor-authoring-apps.json"],
  ],
};

const twinWorkers: ReadonlySet<WorkerName> = new Set([
  "api-apps",
  "mcp-server-apps",
  "app-pages-apps",
]);

const appsPlatformAliases = (worker: WorkerName) => {
  const directory = new URL(".", import.meta.url);
  return Object.fromEntries(
    (appsPlatformSwaps[worker] ?? []).map(([original, variant]) => [
      fileURLToPath(new URL(original, directory)),
      fileURLToPath(new URL(variant, directory)),
    ]),
  );
};

export const workerBuild = (
  worker: WorkerName,
  options: { readonly localTestHooks?: boolean; readonly appsPlatform?: boolean } = {},
): NonNullable<WorkerProps["build"]> => {
  const appsPlatform = options.appsPlatform === true || twinWorkers.has(worker);
  return worker === "compiler"
    ? { output: { plugins: [uploadedModules(worker, appsPlatform)] } }
    : {
        ...(options.localTestHooks === true ||
        (appsPlatform && appsPlatformSwaps[worker] !== undefined)
          ? {
              input: {
                resolve: {
                  alias: {
                    ...(options.localTestHooks === true ? localTestHooks() : {}),
                    ...(appsPlatform ? appsPlatformAliases(worker) : {}),
                  },
                },
              },
            }
          : {}),
        output: {
          entryFileNames: `${worker}-[name].js`,
          chunkFileNames: `${worker}-[name]-[hash].js`,
          strictExecutionOrder: false,
          codeSplitting: {
            groups: [
              ...(worker === "dashboard"
                ? [{ name: "effect", test: "/node_modules/effect/", priority: 1 }]
                : []),
              { name: "dashboard", test: "/web/dist/server/" },
            ],
          },
          keepNames: false,
          sourcemap: "hidden",
          plugins: [
            uploadedModules(worker, appsPlatform),
            ...(worker === "api" ||
            worker === "app-pages" ||
            worker === "mcp-server" ||
            twinWorkers.has(worker)
              ? [sentryArtifacts(worker)]
              : []),
          ],
        },
      };
};
