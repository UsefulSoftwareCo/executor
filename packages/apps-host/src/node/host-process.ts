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
import { ConfigProvider, Duration, Effect, FileSystem, Layer, Path, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import type { BuildFailure } from "../contracts/host-api.ts";
import {
  appLoadLimit,
  defaultFileLimits,
  defaultHostLimits,
  type FileLimits,
  type CopySubrequestLimits,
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
  readonly npmRegistry?: string | undefined;
  readonly onOutput?: ((line: string) => void) | undefined;
  readonly onRestart?: HostStart["onRestart"];
  readonly loader?: "named" | "unnamed" | undefined;
  readonly fileLimits?: FileLimits | undefined;
  readonly hostLimits?: HostLimits | undefined;
  readonly copySubrequests?: CopySubrequestLimits | undefined;
  readonly readsLeaveCopyForTest?: boolean | undefined;
  readonly platformSubrequestsForTest?: number | undefined;
  readonly probeCopyForTest?: "forged" | "unanswered" | undefined;
  readonly setWakePauseForTest?:
    | { readonly beyondMs: number; readonly pauseMs: number }
    | undefined;
  readonly setWakeLateForTest?: { readonly beyondMs: number; readonly lateMs: number } | undefined;
  readonly alarmPauseAfterSettleForTestMs?: number | undefined;
  readonly capabilities?: CapabilitiesHandler | undefined;
  readonly egress?: AppEgress | undefined;
  readonly unreachableForTest?: boolean | undefined;
  readonly failedTouchesForTest?: number | undefined;
  readonly answersLostForTest?: number | undefined;
  readonly answersEmptiedForTest?: number | undefined;
  readonly closesLostForTest?: number | undefined;
  readonly abortCallForTest?:
    | "before-begin"
    | "after-begin"
    | "listing-before-begin"
    | "request-before-begin"
    | "request-after-answer"
    | undefined;
  readonly abortCallTimesForTest?: number | undefined;
  readonly newIsolateAfterStopForTest?: number | undefined;
  readonly wrongAppBuildForTest?: number | undefined;
  readonly deployPauseForTestMs?: number | undefined;
  readonly deployAnswerLostForTest?: number | undefined;
  readonly deployRejectedForTest?: number | undefined;
  readonly alarmDuringCallsForTestMs?: number | undefined;
  readonly alarmWritesFailingForTestMs?: number | undefined;
  readonly settleFailingForTest?: number | undefined;
  readonly removalMarkFailingForTest?: number | undefined;
  readonly admittedFailingForTest?: number | undefined;
  readonly databaseFullForTestMs?: number | undefined;
  readonly settleLateForTest?: number | undefined;
  readonly wakeLateForTest?: number | undefined;
  readonly ingestFailingForTest?: number | undefined;
  readonly beginFailingForTest?: number | undefined;
  readonly recordPrunedForTest?: number | undefined;
  readonly eventsRefusedForTest?: number | undefined;
  readonly eventsRetryForTestMs?: number | undefined;
  readonly eventsDroppedForTest?: number | undefined;
  readonly eventsRefusedOnFirstBuildForTest?: number | undefined;
  readonly cleanupFailingForTest?: number | undefined;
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
          JsonBinding.local("LOADED_APPS_LIMIT", limits.loadedApps),
          JsonBinding.local("STARTS_AT_ONCE", limits.startsAtOnce),
          JsonBinding.local("FIRST_RESPONSE_MS", limits.firstResponseMs),
          JsonBinding.local("FIRST_RESPONSE_CEILING_MS", limits.firstResponseCeilingMs),
          JsonBinding.local("DATABASE_BYTES_LIMIT", limits.databaseBytes),
          JsonBinding.local("RECORDS_BYTES_LIMIT", limits.recordsBytes),
          JsonBinding.local("IDLE_GAP_MS", limits.idleGapMs),
          JsonBinding.local("IDLE_HOLD_MS", limits.idleHoldMs),
          JsonBinding.local("APP_COPY_SUBREQUESTS", options.copySubrequests ?? null),
          JsonBinding.local("READS_LEAVE_COPY_FOR_TEST", options.readsLeaveCopyForTest === true),
          JsonBinding.local(
            "PLATFORM_SUBREQUESTS_FOR_TEST",
            options.platformSubrequestsForTest ?? null,
          ),
          JsonBinding.local("PROBE_COPY_FOR_TEST", options.probeCopyForTest ?? null),
          JsonBinding.local("SET_WAKE_PAUSE_FOR_TEST", options.setWakePauseForTest ?? null),
          JsonBinding.local("SET_WAKE_LATE_FOR_TEST", options.setWakeLateForTest ?? null),
          JsonBinding.local(
            "ALARM_PAUSE_AFTER_SETTLE_FOR_TEST_MS",
            options.alarmPauseAfterSettleForTestMs ?? 0,
          ),
          JsonBinding.local("FAILED_TOUCHES_FOR_TEST", options.failedTouchesForTest ?? 0),
          JsonBinding.local("ANSWERS_LOST_FOR_TEST", options.answersLostForTest ?? 0),
          JsonBinding.local("ANSWERS_EMPTIED_FOR_TEST", options.answersEmptiedForTest ?? 0),
          JsonBinding.local("CLOSES_LOST_FOR_TEST", options.closesLostForTest ?? 0),
          JsonBinding.local("ABORT_CALL_FOR_TEST", options.abortCallForTest ?? ""),
          JsonBinding.local("ABORT_CALL_TIMES_FOR_TEST", options.abortCallTimesForTest ?? 1),
          JsonBinding.local("WRONG_APP_BUILD_FOR_TEST", options.wrongAppBuildForTest ?? 0),
          JsonBinding.local(
            "NEW_ISOLATE_AFTER_STOP_FOR_TEST",
            options.newIsolateAfterStopForTest ?? 0,
          ),
          JsonBinding.local("DEPLOY_PAUSE_FOR_TEST_MS", options.deployPauseForTestMs ?? 0),
          JsonBinding.local("DEPLOY_ANSWER_LOST_FOR_TEST", options.deployAnswerLostForTest ?? 0),
          JsonBinding.local("DEPLOY_REJECTED_FOR_TEST", options.deployRejectedForTest ?? 0),
          JsonBinding.local(
            "ALARM_DURING_CALLS_FOR_TEST_MS",
            options.alarmDuringCallsForTestMs ?? 0,
          ),
          JsonBinding.local("SETTLE_FAILING_FOR_TEST", options.settleFailingForTest ?? 0),
          JsonBinding.local(
            "REMOVAL_MARK_FAILING_FOR_TEST",
            options.removalMarkFailingForTest ?? 0,
          ),
          JsonBinding.local("ADMITTED_FAILING_FOR_TEST", options.admittedFailingForTest ?? 0),
          JsonBinding.local("DATABASE_FULL_FOR_TEST_MS", options.databaseFullForTestMs ?? 0),
          JsonBinding.local("SETTLE_LATE_FOR_TEST", options.settleLateForTest ?? 0),
          JsonBinding.local("WAKE_LATE_FOR_TEST", options.wakeLateForTest ?? 0),
          JsonBinding.local("INGEST_FAILING_FOR_TEST", options.ingestFailingForTest ?? 0),
          JsonBinding.local("BEGIN_FAILING_FOR_TEST", options.beginFailingForTest ?? 0),
          JsonBinding.local("RECORD_PRUNED_FOR_TEST", options.recordPrunedForTest ?? 0),
          JsonBinding.local("EVENTS_REFUSED_FOR_TEST", options.eventsRefusedForTest ?? 0),
          JsonBinding.local("EVENTS_RETRY_FOR_TEST_MS", options.eventsRetryForTestMs ?? 0),
          JsonBinding.local("EVENTS_DROPPED_FOR_TEST", options.eventsDroppedForTest ?? 0),
          JsonBinding.local(
            "EVENTS_REFUSED_ON_FIRST_BUILD_FOR_TEST",
            options.eventsRefusedOnFirstBuildForTest ?? 0,
          ),
          JsonBinding.local("CLEANUP_FAILING_FOR_TEST", options.cleanupFailingForTest ?? 0),
          JsonBinding.local(
            "ALARM_WRITES_FAILING_FOR_TEST_MS",
            options.alarmWritesFailingForTestMs ?? 0,
          ),
          JsonBinding.local("APPS_PRIVATE_FETCH", options.egress?.allowPrivateAppFetch === true),
          JsonBinding.local("APPS_ALLOWED_ORIGINS", [...(options.egress?.allowedOrigins ?? [])]),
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
        origin: options.unreachableForTest === true ? "http://127.0.0.1:1" : origin.toString(),
        secret,
        send: (request) => send(request, { keepalive: false }),
        socket: (url, headers) =>
          new WebSocket(url, { headers } as unknown as string[]) as unknown as HostSocket,
      },
      stores,
    );
    return {
      ...host,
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
