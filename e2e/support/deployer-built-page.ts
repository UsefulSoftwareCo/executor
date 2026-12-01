import { Config, Effect, FileSystem, Path, Semaphore } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { readAppDirectory, type AppSourceFile } from "./app-source.ts";

export const deployerBuiltPages = (source: ReadonlyArray<AppSourceFile>, registry?: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
    const from = registry ?? (yield* Config.String("E2E_NPM_REGISTRY"));
    const manifest = source.find((file) => file.path === "package.json");
    if (manifest === undefined)
      return yield* Effect.die(new Error("The app's source has no package.json"));

    const installed = yield* fs.makeTempDirectoryScoped({ prefix: "executor-deployer-page-" });
    yield* fs.writeFileString(path.join(installed, "package.json"), manifest.content);
    yield* processes
      .string(
        ChildProcess.make("bun", ["install", "--ignore-scripts", "--no-progress"], {
          cwd: installed,
          env: {
            BUN_CONFIG_REGISTRY: from,
            BUN_INSTALL_CACHE_DIR: path.join(installed, ".bun-cache"),
          },
          extendEnv: true,
        }),
      )
      .pipe(Effect.withSpan("The deployer installs the app's dependencies, its Vite included"));
    yield* fs.remove(path.join(installed, ".bun-cache"), { recursive: true, force: true });
    const vite = path.join(installed, "node_modules", "vite", "bin", "vite.js");
    if (!(yield* fs.exists(vite)))
      return yield* Effect.die(new Error(`The deployer's install left no Vite at ${vite}`));

    const one = yield* Semaphore.make(1);
    return (files: ReadonlyArray<AppSourceFile>) =>
      Effect.scoped(
        Effect.gen(function* () {
          const author = installed;
          for (const name of yield* fs.readDirectory(author))
            if (name !== "node_modules")
              yield* fs.remove(path.join(author, name), { recursive: true, force: true });
          yield* Effect.forEach(
            files,
            (file) =>
              Effect.gen(function* () {
                const written = path.join(author, file.path);
                yield* fs.makeDirectory(path.dirname(written), { recursive: true });
                yield* fs.writeFileString(written, file.content);
              }),
            { discard: true },
          );
          const output = yield* fs.makeTempDirectoryScoped({ prefix: "executor-deployer-dist-" });
          yield* processes
            .string(
              ChildProcess.make("bun", [vite, "build", "--outDir", output, "--emptyOutDir"], {
                cwd: path.join(author, "ui"),
                env: { NO_COLOR: "1" },
                extendEnv: true,
              }),
            )
            .pipe(Effect.withSpan("The deployer builds ui/ with the app's own Vite"));
          const built = yield* readAppDirectory(output);
          if (!built.some((file) => file.path === "index.html"))
            return yield* Effect.die(new Error("The deployer's Vite build wrote no index.html"));
          return [
            ...files.filter((file) => !file.path.startsWith("ui/dist/")),
            ...built.map((file) => ({ path: `ui/dist/${file.path}`, content: file.content })),
          ];
        }),
      ).pipe(one.withPermits(1));
  });
