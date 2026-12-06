import { nativeRepositories, systemGit } from "@executor-js/app-source/node";
import { filesystemBlobStore, workerdApps } from "@executor-js/sdk/node/workerd";
import type { HostEgress } from "@executor-js/utils/url-policy";
import { McpBackendExtension } from "@executor-js/hosted-server";
import { Config, Effect, Layer, Option, Path } from "effect";
import { SqlClient } from "effect/sql";
import { allowPrivateAppFetch, dataDirectory, npmRegistry } from "./contracts/config.ts";
import { selfHostExecutorServices } from "./implementation/executor-services.ts";
import { selfHostMcpExtension } from "./implementation/apps-host.ts";
import { selfHostAppsHostOnBun } from "./implementation/apps-host-bun.ts";

const acquire =
  (appsPlatform: boolean) =>
  (executor: Parameters<Parameters<typeof selfHostExecutorServices>[1]>[0]) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const directory = yield* dataDirectory;
      const origin = yield* Config.String("BETTER_AUTH_URL");
      const hostname = yield* Config.String("HOST").pipe(Config.withDefault("0.0.0.0"));
      const port = yield* Config.Number("PORT").pipe(Config.withDefault(4400));
      const listener = hostname === "0.0.0.0" || hostname === "::" ? "127.0.0.1" : hostname;
      const blobs = filesystemBlobStore({ directory: path.resolve(directory, "builds") });
      const host = yield* workerdApps({
        directory: path.resolve(directory, "workerd"),
        blobs,
        executor,
        legacyDataDirectories: [
          path.resolve(directory, "app-data"),
          path.resolve(directory, "workflow-engine"),
        ],
        allowPrivateAppFetch: yield* allowPrivateAppFetch,
        encryptionKey: yield* Config.Redacted("EXECUTOR_ENCRYPTION_KEY"),
        ...Option.match(yield* npmRegistry, {
          onNone: () => ({}),
          onSome: (registry) => ({ npmRegistry: registry }),
        }),
        selfOrigin: {
          origin,
          address: `${listener.includes(":") ? `[${listener}]` : listener}:${port}`,
        },
      });
      return {
        ...host,
        blobs,
        repositories: nativeRepositories(
          path.resolve(directory, "repositories"),
          systemGit,
          appsPlatform,
        ),
      };
    });

export const selfHostExecutor = (egress: HostEgress, appsPlatform: boolean) =>
  appsPlatform
    ? Layer.merge(
        selfHostExecutorServices(egress, acquire(true), selfHostAppsHostOnBun),
        Layer.effect(
          McpBackendExtension,
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const origin = yield* Config.String("BETTER_AUTH_URL").pipe(Effect.orDie);
            return selfHostMcpExtension(sql, origin);
          }),
        ),
      )
    : selfHostExecutorServices(egress, acquire(false));
