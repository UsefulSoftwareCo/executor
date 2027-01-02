import { Runtime as LocalRuntime, layerLocalRuntime } from "@alchemy.run/cloudflare-runtime/core";
import {
  DurableObjectNamespace,
  Json as JsonBinding,
  Loopback,
  WorkerLoader,
} from "@alchemy.run/cloudflare-runtime/core/bindings";
import * as AlchemyPlugin from "@alchemy.run/cloudflare-runtime/core/Plugin";
import { Internet, InternetLive } from "@alchemy.run/cloudflare-runtime/core/globals/Internet";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ConfigProvider, Duration, Effect, FileSystem, Layer, Option, Path, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import type { BuildFailure } from "../contracts/host-api.ts";
import {
  appLoadLimit,
  defaultFileLimits,
  defaultHostLimits,
  type FileLimits,
  type HostLimits,
} from "../contracts/limits.ts";
import {
  controlHandler,
  fileSystemStores,
  makeAppsHost,
  type AppEgress,
  type AppsHost,
  type CapabilitiesHandler,
  type HostSocket,
  type HostStart,
  copyShippedVendorSetsIntoTheInstanceStore,
} from "./host-client.ts";
import { localProcesses } from "./local-process.ts";
import { appWorkerIdleSeconds, appWorkerLimit } from "@executor-js/sdk/app-workers";
import { appsPackage, hostModules, shippedVendor } from "./host-modules.ts";
import { PAGE_VENDOR_FILE } from "../contracts/page-vendor.ts";
import { shippedPageFiles } from "./page-vendor-files.ts";

export { appsPackage };

export {
  AppsHost,
  controlHandler,
  makeAppsHost,
  type AppEgress,
  type CallSource,
  type HostStores,
} from "./host-client.ts";

const PUBLIC_EGRESS_SERVICE = "apps-host:public-internet";
class PublicEgress extends AlchemyPlugin.Service<PublicEgress>()(
  "cloudflare-runtime/plugin/executor-apps-host-public-egress",
) {}
const publicEgress = Layer.effect(
  PublicEgress,
  Effect.map(Internet, (internet) => ({
    services: [
      {
        name: PUBLIC_EGRESS_SERVICE,
        get network() {
          return {
            ...("network" in internet ? internet.network : undefined),
            allow: ["public"],
            deny: [],
          };
        },
      },
    ],
  })),
).pipe(Layer.provide(InternetLive));

const ShippedVendorSets = Schema.Array(
  Schema.Struct({
    apps: Schema.String,
    effect: Schema.String,
    key: Schema.String,
    subpaths: Schema.optionalKey(Schema.Array(Schema.String)),
    versions: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    entries: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
);

export const startAppsHost = (options: {
  readonly directory: string;
  readonly allowProcesses?: boolean;
  readonly commandVariables?: ReadonlyArray<string> | undefined;
  readonly commandPath?: (() => Promise<string | undefined>) | undefined;
  readonly npmRegistry?: string | undefined;
  readonly onOutput?: ((line: string) => void) | undefined;
  readonly onRestart?: HostStart["onRestart"];
  readonly loader?: "named" | "unnamed" | undefined;
  readonly fileLimits?: FileLimits | undefined;
  readonly hostLimits?: HostLimits | undefined;
  readonly capabilities?: CapabilitiesHandler | undefined;
  readonly egress?: AppEgress | undefined;
  readonly shippedVendor?: string | undefined;
  readonly pageMode?: "files" | "surface" | "surface-then-files" | undefined;
  readonly namedOrganizations?: string | undefined;
}) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const stores = yield* fileSystemStores(
      options.directory,
      options.fileLimits ?? defaultFileLimits,
    );
    const shippedDirectory = options.shippedVendor ?? (yield* shippedVendor);
    yield* copyShippedVendorSetsIntoTheInstanceStore(stores, shippedDirectory);
    const fs = yield* FileSystem.FileSystem;
    const manifest = path.join(shippedDirectory, "supported.json");
    const shippedSets = (yield* fs.exists(manifest).pipe(Effect.orElseSucceed(() => false)))
      ? yield* fs.readFileString(manifest).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(ShippedVendorSets))),
          Effect.catch((error) =>
            Effect.logWarning("The shipped vendor sets' manifest could not be read", {
              manifest,
              error: String(error),
            }).pipe(Effect.as([])),
          ),
        )
      : [];
    const pageVendorPath = path.join(shippedDirectory, PAGE_VENDOR_FILE);
    const pageVendor = (yield* fs.exists(pageVendorPath).pipe(Effect.orElseSucceed(() => false)))
      ? yield* fs.readFileString(pageVendorPath).pipe(
          Effect.map((text) => JSON.parse(text) as unknown),
          Effect.orElseSucceed(() => null),
        )
      : null;
    if (pageVendor === null)
      yield* Effect.logWarning(
        "The app host ships no page vendor set, so it builds no page without its own build configuration: such a deploy is refused with the page's own words",
        { expected: pageVendorPath },
      ).pipe(Effect.annotateLogs("source", "app host"));
    const control = controlHandler(
      stores,
      options.capabilities,
      yield* shippedPageFiles(shippedDirectory),
    );
    const limits = options.hostLimits ?? defaultHostLimits;
    const workers = yield* appWorkerLimit;
    const idleSeconds = yield* appWorkerIdleSeconds;
    const secret = crypto.randomUUID();
    const services = yield* Effect.context<never>();
    const output = (text: string) => {
      const line = text.trimEnd();
      if (line !== "")
        Effect.runForkWith(services)(
          Effect.logInfo(line).pipe(Effect.annotateLogs("source", "app host")),
        );
    };
    let workerd: { readonly stop: () => void } | undefined;
    let replaced: (() => void) | undefined;
    const runtime = yield* Layer.build(
      layerLocalRuntime({ directory: options.directory }).pipe(
        Layer.provide(publicEgress),
        Layer.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)),
        Layer.provide(
          ConfigProvider.layer(
            ConfigProvider.fromUnknown({
              CLOUDFLARE_RUNTIME_HOME: path.join(options.directory, "runtime"),
            }),
          ),
        ),
      ),
    );
    const engine = yield* LocalRuntime.pipe(Effect.provideContext(runtime));
    yield* Effect.logInfo("Starting the app host's workerd", {
      runtimeHome: path.join(options.directory, "runtime"),
      platform: process.platform,
    }).pipe(Effect.annotateLogs("source", "app host"));
    const processes =
      options.allowProcesses === true
        ? yield* localProcesses({
            allowed: options.commandVariables ?? [],
            path: options.commandPath,
          })
        : undefined;
    const origin = yield* engine
      .start({
        name: "executor-apps-host",
        compatibilityDate: "2026-07-30",
        compatibilityFlags: ["nodejs_compat", "enable_request_signal"],
        modules: yield* hostModules,
        durableObjectNamespaces: [
          { className: "AppHost", sql: true, uniqueKey: "executor-apps-host" },
          { className: "WakeBook", sql: true, uniqueKey: "executor-apps-host-wakes" },
          { className: "StartGate", sql: true, uniqueKey: "executor-apps-host-starts" },
        ],
        bindings: [
          WorkerLoader.local("LOADER"),
          ...(processes
            ? [
                Loopback.local({
                  binding: "PROCESSES",
                  name: "executor-local-processes",
                  handler: processes.handle,
                }),
              ]
            : []),
          DurableObjectNamespace.local({ binding: "APPS", className: "AppHost" }),
          DurableObjectNamespace.local({ binding: "WAKES", className: "WakeBook" }),
          DurableObjectNamespace.local({ binding: "STARTS", className: "StartGate" }),
          JsonBinding.local("AUTH", secret),
          JsonBinding.local("LOADER_NAMED", options.loader === "named"),
          JsonBinding.local("NPM_REGISTRY", options.npmRegistry ?? ""),
          JsonBinding.local("APPS_PACKAGE", yield* appsPackage),
          JsonBinding.local("SHIPPED_VENDOR", shippedSets),
          JsonBinding.local("PAGE_VENDOR", pageVendor),
          JsonBinding.local("PAGE_MODE", options.pageMode ?? "surface-then-files"),
          JsonBinding.local("WAKE_LIMIT_PER_HOUR", limits.wakesPerHour),
          JsonBinding.local("WAKE_SPACING_MS", limits.wakeSpacingMs),
          JsonBinding.local("STARTS_AT_ONCE", limits.startsAtOnce),
          JsonBinding.local("APP_WORKERS", Option.getOrNull(workers)),
          JsonBinding.local("APP_WORKER_IDLE_SECONDS", Option.getOrNull(idleSeconds)),
          JsonBinding.local("FIRST_RESPONSE_MS", limits.firstResponseMs),
          JsonBinding.local("FIRST_RESPONSE_CEILING_MS", limits.firstResponseCeilingMs),
          JsonBinding.local("DATABASE_BYTES_LIMIT", limits.databaseBytes),
          JsonBinding.local("RECORDS_BYTES_LIMIT", limits.recordsBytes),
          JsonBinding.local("APPS_PRIVATE_FETCH", options.egress?.allowPrivateAppFetch === true),
          JsonBinding.local("APPS_PRIVATE_ORIGINS", [...(options.egress?.privateOrigins ?? [])]),
          JsonBinding.local(
            "EXECUTOR_APPS_PLATFORM_ORGANIZATIONS",
            options.namedOrganizations ?? "",
          ),
          Effect.succeed({ name: "PUBLIC_FETCH", service: { name: PUBLIC_EGRESS_SERVICE } }),
          Loopback.local({
            binding: "CONTROL",
            name: "executor-apps-host-control",
            handler: control,
          }),
        ],
        logging: { onOutput: options.onOutput ?? output },
        onProcess: (process: { readonly stop: () => void }) => {
          workerd = process;
        },
        onRestart: (exit: { exitCode: number | null; signal: string | null; stderr: string }) => {
          const waiting = replaced;
          replaced = undefined;
          waiting?.();
          return options.onRestart?.(
            { at: Date.now(), exitCode: exit.exitCode, signal: exit.signal },
            exit.stderr,
          );
        },
      })
      .pipe(Effect.provideContext(runtime));
    yield* Effect.logInfo("The app host's workerd answers", { origin: origin.toString() }).pipe(
      Effect.annotateLogs("source", "app host"),
    );
    const send = yield* FetchHttpClient.Fetch;
    const host = makeAppsHost(
      {
        origin: origin.toString(),
        secret,
        send: (request) => send(request, { keepalive: false }),
        socket: (url, headers) =>
          new WebSocket(url, { headers } as unknown as string[]) as unknown as HostSocket,
      },
      stores,
    );
    return {
      ...host,
      ...(processes === undefined ? {} : { commandHint: processes.hint }),
      restartHost: Effect.gen(function* () {
        yield* Effect.logWarning(
          "Restarting the app host's workerd: a step outlived its bound",
        ).pipe(Effect.annotateLogs("source", "app host"));
        yield* Effect.callback<void>((resume) => {
          replaced = () => resume(Effect.void);
          workerd?.stop();
        }).pipe(Effect.timeout(Duration.millis(appLoadLimit.ms)), Effect.ignore);
        yield* Effect.logInfo("The app host's workerd was replaced and answers again").pipe(
          Effect.annotateLogs("source", "app host"),
        );
      }),
    } satisfies AppsHost;
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)));

export type { BuildFailure };

export const nodeAppsHost =
  (options: Omit<Parameters<typeof startAppsHost>[0], "capabilities" | "hostLimits">) =>
  (control: HostStart) =>
    startAppsHost({
      ...options,
      capabilities: control.capabilities,
      hostLimits: control.hostLimits,
      onRestart: control.onRestart,
    });
