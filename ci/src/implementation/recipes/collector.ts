import { homedir } from "node:os";
import { Effect, FileSystem, Path, Semaphore } from "effect";
import type { PlatformTarget } from "../../contracts/products.ts";
import { failure, type BuildContext, type Recipe } from "../recipe.ts";
import { productId, targets, type Target } from "../targets.ts";
import { binaryFacts, sha256 } from "./natives.ts";

const recipeFile = "ci/src/implementation/recipes/collector.ts";

const toolchainLock = Semaphore.makeUnsafe(1);

export const collector = (name: PlatformTarget) => productId("collector", name);

const collectorImageContext = "ci/docker/collector.Dockerfile";

export const collectorBuilderImage = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const recipe = yield* fs.readFile(path.join(root, collectorImageContext));
    return `executor-ci-collector:${sha256(recipe).slice(0, 16)}`;
  });

export const collectorSources = [
  "packages/telemetry/collector/**",
  "!packages/telemetry/collector/target/**",
  "packages/telemetry/scripts/build-collector.ts",
  recipeFile,
];

const stageCrate = (context: BuildContext, workspace: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    for (const relative of [
      "packages/telemetry/collector",
      "packages/telemetry/scripts/build-collector.ts",
    ]) {
      yield* fs.makeDirectory(path.dirname(path.join(workspace, relative)), { recursive: true });
      yield* fs.copy(path.join(context.root, relative), path.join(workspace, relative));
    }
    yield* fs.remove(path.join(workspace, "packages/telemetry/collector/target"), {
      recursive: true,
      force: true,
    });
    yield* context.run("git", ["init", "--quiet"], { cwd: workspace });
  });

const collectorRecipe = (target: Target): Recipe => {
  const linux = target.platform === "linux";
  const windows = target.platform === "win32";
  const executable = windows ? "executor-collector.exe" : "executor-collector";
  return {
    id: collector(target.name),
    target: target.name,
    versioned: false,
    needsSigning: false,
    buildsOn: linux ? ["linux"] : target.platform === "darwin" ? ["darwin"] : ["win32"],
    sources: linux ? [...collectorSources, collectorImageContext] : collectorSources,
    needs: [],
    values: linux
      ? { builder: "ci/docker/collector.Dockerfile" }
      : windows
        ? { host: "Windows with MSVC" }
        : { host: "macOS with Xcode" },
    outputs: () => [
      { path: executable, role: "intermediate", kind: "file" },
      { path: "NOTICE", role: "intermediate", kind: "file" },
      { path: "cargo-packages.txt", role: "intermediate", kind: "file" },
      { path: "licenses", role: "intermediate", kind: "tree" },
    ],
    writesSourceTree: false,
    build: (context) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const workspace = path.join(context.scratch, "workspace");
        yield* stageCrate(context, workspace);
        const steps = [
          "--target",
          target.name,
          ...(linux ? [] : ["--install-toolchain"]),
          "build",
          "notices",
          "check",
        ];
        if (linux) {
          const image = yield* collectorBuilderImage(context.root);
          yield* context.run("docker", [
            "build",
            "--quiet",
            "-t",
            image,
            "-f",
            path.join(context.root, collectorImageContext),
            path.join(context.root, "ci/docker"),
          ]);
          const cache = path.join(homedir(), ".cache/executor-products/cargo");
          const targets = path.join(homedir(), ".cache/executor-products/collector");
          yield* fs.makeDirectory(cache, { recursive: true });
          yield* fs.makeDirectory(targets, { recursive: true });
          yield* fs.makeDirectory(path.join(context.scratch, "home"));
          const identity = (yield* context.capture("id", ["-u"])).trim();
          const group = (yield* context.capture("id", ["-g"])).trim();
          yield* context.run("docker", [
            "run",
            "--rm",
            "--user",
            `${identity}:${group}`,
            "-e",
            "HOME=/work/home",
            "-e",
            "CARGO_HOME=/work/cargo",
            "-e",
            "XDG_CACHE_HOME=/work/cache",
            "-e",
            "CI=true",
            "-v",
            `${workspace}:/work/src`,
            "-v",
            `${path.join(context.scratch, "home")}:/work/home`,
            "-v",
            `${targets}:/work/cache`,
            "-v",
            `${cache}:/work/cargo`,
            "-w",
            "/work/src",
            image,
            "node",
            "packages/telemetry/scripts/build-collector.ts",
            ...steps,
          ]);
        } else
          yield* toolchainLock.withPermits(1)(
            context.run("node", ["packages/telemetry/scripts/build-collector.ts", ...steps], {
              cwd: workspace,
              env: { CI: "true" },
            }),
          );
        const built = path.join(workspace, "packages/telemetry/dist/collector");
        for (const name of [executable, "NOTICE", "cargo-packages.txt", "licenses"])
          yield* fs.copy(path.join(built, name), path.join(context.out, name));
      }).pipe(failure(context)),
    check: (context) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const binary = path.join(context.files, executable);
        const facts = yield* binaryFacts(context, binary, target);
        if (target.name !== `${process.platform}-${process.arch}`)
          return { ...facts, smoke: "not run: another platform" };
        yield* context.run("node", [
          path.join(context.root, "packages/telemetry/scripts/build-collector.ts"),
          "--target",
          target.name,
          "--executable",
          binary,
          "smoke",
        ]);
        return { ...facts, smoke: "passed" };
      }),
  };
};

export const collectorRecipes: ReadonlyArray<Recipe> = targets.map(collectorRecipe);
