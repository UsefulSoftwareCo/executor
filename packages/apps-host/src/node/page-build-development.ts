import { Clock, Duration, Effect, FileSystem, Layer, Path } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { PageBuildFailed, PageBuilder, describeBuiltPage, type PageSource } from "./page-build.ts";
import {
  collectOutput,
  hasLockfile,
  injectAppsPackage,
  keptOutput,
  outputTail,
  sourceProblem,
  viteOf,
  writeSource,
} from "./page-build-steps.ts";

export const UNSANDBOXED_PAGE_BUILD = "executor-unsandboxed-page-build";

export interface BunCommand {
  readonly command: string;
  readonly env: Readonly<Record<string, string>>;
}

const compiledExecutable = () =>
  (globalThis as { Bun?: { main?: string } }).Bun?.main?.startsWith("/$bunfs/") === true ||
  (globalThis as { Bun?: { main?: string } }).Bun?.main?.startsWith("B:/~BUN/") === true;

export const refuseUnsandboxedInReleasedBuild = Effect.suspend(() =>
  compiledExecutable()
    ? Effect.die(
        new Error(
          "The unsandboxed page builder runs only from a source checkout, never in a released build.",
        ),
      )
    : Effect.void,
);

const currentBun = (): BunCommand =>
  process.versions.bun === undefined
    ? { command: "bun", env: {} }
    : { command: process.execPath, env: {} };

export interface DevelopmentPageBuildOptions {
  readonly bun: BunCommand;
  readonly cacheDirectory: string;
  readonly scratchDirectory?: string | undefined;
  readonly path?: string | undefined;
  readonly registry?: string | undefined;
  readonly appsPackage?: Readonly<Record<string, string>> | undefined;
  readonly installTimeout?: Duration.Input | undefined;
  readonly buildTimeout?: Duration.Input | undefined;
}

const OUTPUT = ".executor-page";

const unsandboxedDevelopmentPageBuilder = (
  options: DevelopmentPageBuildOptions,
): Layer.Layer<
  PageBuilder,
  never,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> =>
  Layer.effect(
    PageBuilder,
    Effect.gen(function* () {
      yield* refuseUnsandboxedInReleasedBuild;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const run = (
        stage: "install" | "build",
        cwd: string,
        args: ReadonlyArray<string>,
        env: Record<string, string>,
        timeout: Duration.Input,
      ) =>
        Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* spawner.spawn(
              ChildProcess.make(options.bun.command, [...args], { cwd, env, extendEnv: false }),
            );
            const output = yield* keptOutput(handle.all, stage);
            const exitCode = yield* handle.exitCode;
            return { exitCode: Number(exitCode), output };
          }),
        ).pipe(
          Effect.timeoutOrElse({
            duration: timeout,
            orElse: () =>
              Effect.fail(
                new PageBuildFailed({
                  stage,
                  message: `The page's ${stage} took longer than ${Duration.format(Duration.fromInputUnsafe(timeout))}.`,
                }),
              ),
          }),
          Effect.catchTag("PlatformError", (error) =>
            Effect.fail(
              new PageBuildFailed({
                stage,
                message: `Building an app's page needs Bun, and ${options.bun.command} could not be started: ${error.message}. Install Bun (https://bun.sh).`,
              }),
            ),
          ),
          Effect.flatMap(({ exitCode, output }) =>
            exitCode === 0
              ? Effect.void
              : Effect.fail(
                  new PageBuildFailed({
                    stage,
                    message:
                      stage === "install"
                        ? `Installing the app's dependencies failed (exit ${exitCode}):\n${outputTail(output)}`
                        : `vite build failed (exit ${exitCode}):\n${outputTail(output)}`,
                  }),
                ),
          ),
        );

      const build = (source: PageSource) =>
        Effect.scoped(
          Effect.gen(function* () {
            const problem = sourceProblem(source);
            if (problem !== undefined)
              return yield* new PageBuildFailed({ stage: "source", message: problem });
            if (options.scratchDirectory !== undefined)
              yield* fs.makeDirectory(options.scratchDirectory, { recursive: true });
            yield* fs.makeDirectory(options.cacheDirectory, { recursive: true });
            const directory = yield* fs.makeTempDirectoryScoped({
              prefix: "executor-page-",
              ...(options.scratchDirectory === undefined
                ? {}
                : { directory: options.scratchDirectory }),
            });
            const home = path.join(directory, ".home");
            yield* fs.makeDirectory(home);
            yield* writeSource(directory, source, options.appsPackage);
            const env: Record<string, string> = {
              ...options.bun.env,
              PATH: options.path ?? process.env.PATH ?? "/usr/bin:/bin",
              HOME: home,
              BUN_INSTALL_CACHE_DIR: options.cacheDirectory,
              NO_COLOR: "1",
              CI: "1",
              ...(options.registry === undefined
                ? {}
                : { NPM_CONFIG_REGISTRY: options.registry, BUN_CONFIG_REGISTRY: options.registry }),
            };
            const locked = hasLockfile(source);
            const installStarted = yield* Clock.currentTimeMillis;
            yield* run(
              "install",
              directory,
              [
                "install",
                "--ignore-scripts",
                "--no-progress",
                ...(locked ? ["--frozen-lockfile"] : []),
              ],
              env,
              options.installTimeout ?? "3 minutes",
            );
            const installMs = (yield* Clock.currentTimeMillis) - installStarted;
            yield* injectAppsPackage(directory, options.appsPackage);
            const vite = yield* viteOf(directory);
            const output = path.join(directory, OUTPUT);
            const buildStarted = yield* Clock.currentTimeMillis;
            yield* run(
              "build",
              path.join(directory, "ui"),
              ["--bun", vite, "build", "--outDir", output, "--emptyOutDir"],
              env,
              options.buildTimeout ?? "3 minutes",
            );
            const buildMs = (yield* Clock.currentTimeMillis) - buildStarted;
            const files = yield* collectOutput(output);
            return yield* describeBuiltPage(files, source, { builtBy: "host", installMs, buildMs });
          }),
        ).pipe(
          Effect.catchTag("PlatformError", (error) =>
            Effect.fail(new PageBuildFailed({ stage: "output", message: error.message })),
          ),
          Effect.withSpan(UNSANDBOXED_PAGE_BUILD),
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
        );

      return PageBuilder.of({ build });
    }),
  );

export interface HostPageBuildOptions {
  readonly directory: string;
  readonly registry?: string | undefined;
  readonly appsPackage?: Readonly<Record<string, string>> | undefined;
}

export const hostPageBuilder = (
  options: HostPageBuildOptions,
): Layer.Layer<
  PageBuilder,
  never,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> =>
  unsandboxedDevelopmentPageBuilder({
    bun: currentBun(),
    cacheDirectory: `${options.directory}/cache`,
    scratchDirectory: `${options.directory}/scratch`,
    registry: options.registry,
    appsPackage: options.appsPackage,
  });
