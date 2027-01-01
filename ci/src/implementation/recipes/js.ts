import { Effect, FileSystem, Path } from "effect";
import { copyTree } from "../store-local.ts";
import { failure, noCheck, type BuildContext, type Recipe } from "../recipe.ts";
import { installInputs, notBuildInputs, productId } from "../targets.ts";
import { namesFromSource } from "../on-demand-names.ts";
import { bundleNodeRuntime, bundleStandalone, uncoveredInputs } from "./runtime.ts";

const recipeFile = "ci/src/implementation/recipes/js.ts";

export const jsInputs = [
  ...installInputs,
  "tsconfig.json",
  "packages/**",
  "!packages/telemetry/collector/**",
  recipeFile,
  ...notBuildInputs,
];

export const appsFramework = productId("apps-framework");
export const appsVendorSets = productId("apps-vendor-sets");
export const viewer = productId("viewer");
export const localWeb = productId("local-web");
export const runtimeJs = productId("runtime-js");
export const desktopShell = productId("desktop-shell");

export const placeInTree = (context: BuildContext, from: string, treePath: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const destination = path.join(context.root, treePath);
    yield* fs.remove(destination, { recursive: true, force: true });
    yield* fs.makeDirectory(path.dirname(destination), { recursive: true });
    yield* fs.copy(from, destination);
  }).pipe(Effect.mapError((error) => context.fail(`placing ${treePath}: ${String(error)}`)));

const copyOut = (context: BuildContext, treePath: string, outPath: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.copy(path.join(context.root, treePath), path.join(context.out, outPath));
  }).pipe(Effect.mapError((error) => context.fail(`collecting ${treePath}: ${String(error)}`)));

const packageScript = (
  id: typeof appsFramework,
  directory: string,
  output: string,
  sources: ReadonlyArray<string>,
  needs: ReadonlyArray<{ readonly id: typeof appsFramework; readonly treePath: string }> = [],
): Recipe => ({
  id,
  target: "neutral",
  versioned: false,
  needsSigning: false,
  buildsOn: ["linux", "darwin"],
  sources,
  needs: needs.map((need) => need.id),
  values: {},
  outputs: () => [{ path: "dist", role: "intermediate", kind: "tree" }],
  writesSourceTree: true,
  build: (context) =>
    Effect.gen(function* () {
      for (const need of needs)
        yield* placeInTree(context, context.product(need.id), need.treePath);
      yield* context.run("bun", ["run", "--cwd", directory, "build"], {
        cwd: context.root,
      });
      yield* copyOut(context, output, "dist");
    }),
  check: noCheck,
});

export const appsFrameworkRecipe = packageScript(
  appsFramework,
  "packages/apps",
  "packages/apps/dist",
  jsInputs,
);

const appsVendorSetSources = [
  ...installInputs,
  "packages/apps-next/package.json",
  "packages/apps-next/bun.lock",
  "packages/apps-next/src/**",
  "packages/apps-host/package.json",
  "packages/apps-host/src/node/vendor-sets.ts",
  "packages/apps-host/src/node/vendor-install.ts",
  "packages/apps-host/src/node/page-vendor-set.ts",
  "packages/apps-host/scripts/publish-vendor-sets.ts",
  "packages/apps-host/scripts/esbuild-in-node.mjs",
  recipeFile,
  ...notBuildInputs,
];

export const appsVendorSetsRecipe: Recipe = {
  id: appsVendorSets,
  target: "neutral",
  versioned: false,
  needsSigning: false,
  buildsOn: ["linux", "darwin"],
  sources: appsVendorSetSources,
  needs: [],
  values: {},
  outputs: () => [{ path: "vendor", role: "intermediate", kind: "tree" }],
  writesSourceTree: false,
  build: (context) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* context.run(
        "node",
        [
          "--import=./packages/apps-host/scripts/esbuild-in-node.mjs",
          "packages/apps-host/scripts/publish-vendor-sets.ts",
          context.out,
        ],
        { cwd: context.root },
      );
      for (const file of ["vendor/supported.json", "vendor/page-files.json"]) {
        if (!(yield* fs.exists(path.join(context.out, file))))
          return yield* context.fail(`publish-vendor-sets produced no ${file}`);
      }
    }).pipe(failure(context)),
  check: noCheck,
};

export const viewerRecipe = packageScript(
  viewer,
  "packages/telemetry/viewer",
  "packages/telemetry/dist/viewer",
  jsInputs,
);

export const localWebRecipe = packageScript(localWeb, "apps/local/web", "apps/local/web/dist", [
  ...jsInputs,
  "apps/local/web/**",
  "apps/local/server/**",
]);

const runtimeSources = [
  ...jsInputs,
  "apps/local/server/**",
  "apps/local/web/src/**",
  "scripts/releases/standalone-entry.ts",
  "scripts/releases/release-identity.mjs",
  "ci/src/implementation/recipes/runtime.ts",
  "ci/src/implementation/cli-start.ts",
  "ci/src/implementation/on-demand-names.ts",
  "ci/src/implementation/import-names.ts",
];

const placed = ["packages/apps/dist/", "apps/local/web/dist/"];

export const runtimeJsRecipe: Recipe = {
  id: runtimeJs,
  target: "neutral",
  versioned: false,
  needsSigning: false,
  buildsOn: ["linux", "darwin"],
  sources: runtimeSources,
  needs: [appsFramework, localWeb],
  values: {},
  outputs: () => [
    { path: "standalone", role: "intermediate", kind: "tree" },
    { path: "on-demand.json", role: "intermediate", kind: "file" },
    { path: "node-runtime", role: "intermediate", kind: "tree" },
    { path: "node-meta.json", role: "intermediate", kind: "file" },
  ],
  writesSourceTree: true,
  build: (context) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* placeInTree(
        context,
        path.join(context.product(appsFramework), "dist"),
        "packages/apps/dist",
      );
      yield* placeInTree(
        context,
        path.join(context.product(localWeb), "dist"),
        "apps/local/web/dist",
      );
      const standalone = yield* bundleStandalone(
        context.root,
        path.join(context.out, "standalone"),
      );
      const names = yield* namesFromSource(context.root, standalone);
      yield* fs.writeFileString(path.join(context.out, "on-demand.json"), JSON.stringify(names));
      const inTree = path.join(context.root, ".local/runtime-js/node-runtime");
      yield* fs.remove(inTree, { recursive: true, force: true });
      const node = yield* bundleNodeRuntime(context.root, inTree);
      const nodeRuntime = path.join(context.out, "node-runtime");
      yield* copyTree(inTree, nodeRuntime);
      yield* fs.remove(inTree, { recursive: true });
      yield* fs.writeFileString(path.join(context.out, "node-meta.json"), JSON.stringify(node));
      const debug = path.join(context.out, "debug");
      for (const file of (yield* fs.readDirectory(nodeRuntime, { recursive: true })).toSorted()) {
        if (!file.endsWith(".map")) continue;
        yield* fs.makeDirectory(path.dirname(path.join(debug, file)), { recursive: true });
        yield* fs.rename(path.join(nodeRuntime, file), path.join(debug, file));
      }
      const uncovered = [
        ...uncoveredInputs(standalone, runtimeSources, placed),
        ...uncoveredInputs(node, runtimeSources, placed),
      ];
      if (uncovered.length > 0)
        return yield* context.fail(
          `The bundle read ${new Set(uncovered).size} files its key does not cover, such as ${[...new Set(uncovered)].slice(0, 8).join(", ")}`,
        );
      return {
        "standalone inputs": String(Object.keys(standalone.inputs).length),
        "modules loaded on demand": String(Object.keys(names.chunks).length),
        "node runtime inputs": String(Object.keys(node.inputs).length),
      };
    }).pipe(failure(context)),
  check: noCheck,
};

const desktopSources = [...jsInputs, "apps/local/desktop/**"];

export const desktopEntries = [
  "main.cjs",
  "starter.cjs",
  "preload-host.cjs",
  "preload-app.cjs",
  "preload-menu.cjs",
] as const;

export const desktopShellRecipe: Recipe = {
  id: desktopShell,
  target: "neutral",
  versioned: false,
  needsSigning: false,
  buildsOn: ["linux", "darwin"],
  sources: desktopSources,
  needs: [],
  values: {},
  outputs: () => [{ path: "shell", role: "intermediate", kind: "tree" }],
  writesSourceTree: true,
  build: (context) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const shell = path.join(context.out, "shell");
      yield* context.run("node", ["apps/local/desktop/scripts/build.ts", "--release"], {
        cwd: context.root,
      });
      yield* fs.makeDirectory(shell);
      const developmentOnly = [
        "EXECUTOR_DESKTOP_DEV_UPDATE_CONFIG",
        "autoUpdater.forceDevUpdateConfig",
        "autoUpdater.updateConfigPath",
        "development-updates",
        "EXECUTOR_DESKTOP_SYSTEM_DIALOGS",
        "EXECUTOR_DESKTOP_SPELLCHECK",
      ];
      for (const entry of desktopEntries) {
        yield* fs.copyFile(
          path.join(context.root, "apps/local/desktop/dist", entry),
          path.join(shell, entry),
        );
        const bundled = yield* fs.readFileString(path.join(shell, entry));
        for (const development of developmentOnly)
          if (bundled.includes(development))
            return yield* context.fail(`The release ${entry} contains ${development}`);
      }
    }).pipe(failure(context)),
  check: noCheck,
};
