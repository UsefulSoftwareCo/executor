import { installDependencies, type InMemoryFileSystem } from "@cloudflare/worker-bundler";
import { captureTelemetry } from "@executor-js/telemetry";
import { Effect, Schema, Semaphore } from "effect";
import type { WorkerHost } from "./worker-build.ts";
import type { Plugin } from "esbuild";
import { boundBuildMessage, describeBuildCause, RuntimeBuildFailed } from "../contracts/runtime.ts";
import tailwind from "tailwindcss/package.json" with { type: "json" };
import { withoutUrlSecrets } from "@executor-js/utils/url-policy";

const Package = Schema.Struct({
  dependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});

// external: the wordings of `fetchWithTimeout` in patches/@cloudflare%2Fworker-bundler@0.2.4.patch
const unreachable = /: the (?:connection failed|request timed out)/u;
const registryAdvice =
  "Check that Executor can reach the npm registry and the address the package is downloaded from, then deploy again.";

export const workerDependencies = (filesystem: InMemoryFileSystem, host: WorkerHost) =>
  Effect.gen(function* () {
    const { registry, tarballFetch } = host;
    const manifest = filesystem.read("package.json");
    const dependencies =
      manifest === null
        ? {}
        : ((yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Package))(manifest))
            .dependencies ?? {});
    const installLock = yield* Semaphore.make(1);
    const { context } = yield* captureTelemetry;
    let failed: RuntimeBuildFailed | undefined;
    const install = (name: string, version: string, transitive = true) =>
      installLock.withPermits(1)(
        Effect.gen(function* () {
          if (filesystem.read(`node_modules/${name}/package.json`) !== null) return;
          const result = yield* Effect.tryPromise({
            try: () =>
              installDependencies(
                {
                  read: (path) =>
                    path === "package.json"
                      ? JSON.stringify({ dependencies: { [name]: version } })
                      : filesystem.read(path),
                  write: (path, value) => filesystem.write(path, value),
                  delete: (path) => filesystem.delete(path),
                  list: (prefix) => filesystem.list(prefix),
                  flush: () => filesystem.flush(),
                },
                {
                  transitive,
                  ...(registry === undefined ? {} : { registry }),
                  ...(tarballFetch === undefined ? {} : { tarballFetch }),
                },
              ),
            catch: (cause) =>
              new RuntimeBuildFailed({
                stage: "dependencies",
                message: boundBuildMessage(
                  withoutUrlSecrets(
                    `Installing ${name}@${version} failed: ${describeBuildCause(cause)}`,
                  ),
                ),
              }),
          });
          if (
            result.warnings.length > 0 ||
            filesystem.read(`node_modules/${name}/package.json`) === null
          )
            return yield* new RuntimeBuildFailed({
              stage: "dependencies",
              message: boundBuildMessage(
                withoutUrlSecrets(
                  result.warnings.length > 0
                    ? `Installing ${name}@${version} failed: ${result.warnings.join("; ")}${unreachable.test(result.warnings.join("\n")) ? `. ${registryAdvice}` : ""}`
                    : `Installing ${name}@${version} did not produce node_modules/${name}/package.json.`,
                ),
              ),
            });
          yield* Effect.annotateCurrentSpan({
            "executor.build.installed_packages": result.installed.length,
          });
        }).pipe(
          Effect.tapError((error) =>
            Effect.sync(() => {
              failed ??= error;
            }),
          ),
          Effect.withSpan("runtime.cloud.dependencies"),
        ),
      );
    const plugin: Plugin = {
      name: "executor-imported-dependencies",
      setup(build) {
        build.onResolve({ filter: /^[^./]/ }, async (args) => {
          if (args.path === "apps" || args.path.startsWith("apps/")) return undefined;
          if (
            args.kind === "import-rule" &&
            (args.path === "tailwindcss" || args.path.startsWith("tailwindcss/"))
          ) {
            await Effect.runPromiseWith(context)(install("tailwindcss", tailwind.version, false));
            return undefined;
          }
          const parts = args.path.split("/");
          const name = args.path.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
          if (name === undefined || !Object.hasOwn(dependencies, name)) return undefined;
          const version = dependencies[name];
          if (version === undefined) return undefined;
          await Effect.runPromiseWith(context)(install(name, version));
          return undefined;
        });
      },
    };
    return {
      plugin,
      failure: () => failed,
      framework:
        dependencies.apps === undefined
          ? Effect.succeed(false)
          : dependencies.apps === host.apps?.version
            ? host.apps.files.pipe(
                Effect.map((files) => {
                  for (const [path, content] of Object.entries(files))
                    filesystem.write(`node_modules/apps/${path}`, content);
                  return true;
                }),
              )
            : install("apps", dependencies.apps, false).pipe(Effect.as(true)),
    };
  }).pipe(
    Effect.catchTag("SchemaError", (cause) =>
      Effect.fail(
        new RuntimeBuildFailed({
          stage: "dependencies",
          location: { file: "package.json" },
          message: boundBuildMessage(`package.json is invalid: ${cause.message}`),
        }),
      ),
    ),
  );
