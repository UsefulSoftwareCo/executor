import * as BunCrypto from "@effect/platform-bun/BunCrypto";
import * as BunHttpServer from "@effect/platform-bun/BunHttpServer";
import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import { readExecutorSkills, readNewFormatReference } from "@executor-js/app-templates/executor";
import { ScheduleHostReady } from "@executor-js/sdk/scheduling";
import { appsPlatformOn } from "@executor-js/sdk/core";
import { localTelemetry } from "@executor-js/telemetry/local";
import { safeHttpClient } from "@executor-js/utils/safe-fetch/bun";
import { urlPolicyConfig, type HostEgress } from "@executor-js/utils/url-policy";
import {
  Config,
  ConfigProvider,
  Console,
  Deferred,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Schema,
} from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { dataDirectory } from "./contracts/config.ts";
import { selfHostConfiguration } from "./implementation/bootstrap.ts";
import { dashboardFiles } from "./implementation/web.ts";
import { selfHostRouteMap } from "./implementation/routes.ts";
import { UpdateCheckNotRecorded } from "./implementation/update-check.ts";
import { selfHostExecutor } from "./executor.ts";
import { selfHostAppAddress } from "./implementation/apps-host.ts";
import { selfHostDatabase } from "./database.ts";

const settings = Config.all({
  host: Config.String("HOST").pipe(Config.withDefault("0.0.0.0")),
  port: Config.Number("PORT").pipe(Config.withDefault(4400)),
}).pipe(
  Effect.flatMap(
    Schema.decodeUnknownEffect(
      Schema.Struct({
        host: Schema.NonEmptyString,
        port: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 65535 })),
      }),
    ),
  ),
);

export const selfHostRoutes = Effect.gen(function* () {
  const skills = yield* readExecutorSkills;
  const policy = yield* urlPolicyConfig;
  const egress: HostEgress = { policy, client: yield* safeHttpClient(policy) };
  const appsPlatform = yield* appsPlatformOn;
  const executorServices = Layer.succeedContext(
    yield* Layer.build(selfHostExecutor(egress, appsPlatform)),
  );
  const path = yield* Path.Path;
  const dashboard = yield* dashboardFiles(
    yield* path.fromFileUrl(new URL("../web/dist/", import.meta.url)),
  );
  const fs = yield* FileSystem.FileSystem;
  const checkFile = path.resolve(yield* dataDirectory, "update-check.json");
  return yield* selfHostRouteMap({
    skills,
    egress,
    executorServices,
    dashboard,
    appsHost: appsPlatform ? selfHostAppAddress : undefined,
    newFormatReference: appsPlatform ? yield* readNewFormatReference : undefined,
    updateCheckStore: {
      location: checkFile,
      read: fs.readFileString(checkFile).pipe(Effect.option),
      write: (value) =>
        fs.writeFileString(checkFile, value).pipe(
          Effect.mapError(
            ({ reason }) =>
              new UpdateCheckNotRecorded({
                reason:
                  reason.description === undefined
                    ? reason._tag
                    : `${reason._tag}: ${reason.description}`,
              }),
          ),
        ),
    },
  });
});

const server = Layer.unwrap(
  Effect.gen(function* () {
    const ready = yield* Deferred.make<void>();
    const routes = yield* selfHostRoutes.pipe(
      Effect.provideService(ScheduleHostReady, Deferred.await(ready)),
    );
    return HttpRouter.serve(routes, { disableLogger: true }).pipe(
      Layer.tap(() => Deferred.succeed(ready, undefined)),
      Layer.tap(() => HttpServer.addressFormattedWith((url) => Console.log(`Executor: ${url}`))),
    );
  }),
).pipe(
  Layer.provide(selfHostDatabase),
  Layer.provide(
    Layer.unwrap(
      dataDirectory.pipe(Effect.map((directory) => localTelemetry(directory, "executor-selfhost"))),
    ),
  ),
  Layer.provide(BunHttpServer.layerHttpServices),
);

export const main = Effect.scoped(
  Effect.gen(function* () {
    const { host, port } = yield* settings;
    const listener = yield* Layer.build(
      BunHttpServer.layer({
        hostname: host,
        port,
        idleTimeout: (yield* appsPlatformOn) ? 0 : 30,
      }),
    );
    const bound = yield* HttpServer.HttpServer.pipe(Effect.provideContext(listener));
    const address = bound.address;
    if (!("port" in address)) return yield* Effect.die("Self-host requires a TCP listener");
    const base = yield* ConfigProvider.ConfigProvider;
    const overrides: Record<string, string> = { PORT: String(address.port) };
    for (const key of [
      "BETTER_AUTH_URL",
      "EXECUTOR_OAUTH_CALLBACK_URL",
      "EXECUTOR_APP_UI_BASE_URL",
    ]) {
      const value = yield* Config.String(key).pipe(Config.option);
      if (Option.isSome(value)) {
        const url = URL.parse(value.value);
        if (url !== null && url.port === "0") {
          url.port = String(address.port);
          overrides[key] = key === "EXECUTOR_OAUTH_CALLBACK_URL" ? url.href : url.origin;
        }
      }
    }
    const configuration = yield* selfHostConfiguration.pipe(
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromUnknown(overrides).pipe(ConfigProvider.orElse(base)),
      ),
    );
    return yield* Layer.launch(server.pipe(Layer.provide(Layer.succeedContext(listener)))).pipe(
      Effect.provideService(ConfigProvider.ConfigProvider, configuration),
    );
  }),
).pipe(Effect.provide([BunHttpServer.layerHttpServices, BunCrypto.layerDigest]));

if (import.meta.main) BunRuntime.runMain(main);
