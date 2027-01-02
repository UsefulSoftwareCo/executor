import * as Cloudflare from "alchemy/Cloudflare";
import type { DurableObjectNamespace, WorkerLoader } from "@cloudflare/workers-types";
import { Clock, Effect, Layer, Option, Schema } from "effect";
import { EvaluatedSupervisor } from "@executor-js/app-data/evaluated";
import { coloBindings, coloOf } from "./infrastructure/colo.ts";
import {
  makeFacetSupervisor,
  FacetInvocation,
  type FacetBundle,
} from "@executor-js/app-data/cloudflare";
import { AppData } from "./infrastructure/app-data-worker.ts";
import { AppDataSupervisor, appDataSupervisors } from "./infrastructure/app-data.ts";
import { AppCluster } from "./infrastructure/app-cluster.ts";
import { RuntimeContext } from "alchemy";
import { CacheCommand, CacheError } from "@executor-js/app-cache/contracts";
import { refusalOf } from "@executor-js/app-cache/sqlite";
import { BlobStore } from "@executor-js/sdk/core";
import {
  IsolateStarted,
  makeAppRunner,
  serveAppRunner,
  type AppDataHost,
  type AppRunnerHost,
  type ServedAppRunner,
  type RemoteCapabilities,
} from "@executor-js/sdk/workerd";
import { owned, withRemoteSpan } from "@executor-js/telemetry";
import { cloudBuildReader } from "./infrastructure/blobs.ts";
import { cloudOrigin } from "./infrastructure/stage.ts";
import { loadCloudBuildRecord, loadCloudFramework } from "./implementation/build-storage.ts";
import { cacheCalls } from "./implementation/cache-calls.ts";
import { atFreshObject, notStarted } from "./implementation/webhook-retry.ts";
import { cachedRuntimeBuilds } from "./implementation/runtime-build-cache.ts";
import { appCredentialOutbound, appOutboundBindings } from "./infrastructure/app-outbound.ts";
import { sentryBindings } from "./infrastructure/sentry.ts";
import { workerBuild } from "./infrastructure/worker-build.ts";
import { HttpServerResponse } from "effect/http";
import {
  cloudTelemetry,
  sampledCloudObservability,
  telemetryBindings,
} from "./infrastructure/telemetry.ts";
import { identityBindings } from "./infrastructure/release.ts";
import { workerCode } from "./infrastructure/deploy-bundles.ts";
import { workerIdentity } from "./implementation/worker-identity.ts";
import { doLocationHintBinding, doLocationHintFromEnv } from "./infrastructure/location-hint.ts";

const NativeLoader = Schema.declare(
  (value): value is Pick<WorkerLoader, "get"> =>
    typeof value === "object" &&
    value !== null &&
    "get" in value &&
    typeof value.get === "function",
);
const NativeSupervisors = Schema.declare(
  (value): value is Pick<DurableObjectNamespace, "idFromName"> =>
    typeof value === "object" &&
    value !== null &&
    "idFromName" in value &&
    typeof value.idFromName === "function",
);

const CacheAnswered = Schema.Struct({
  supervisor: Schema.Struct({
    ...EvaluatedSupervisor.fields,
    colo: Schema.String,
    wokeEarlier: Schema.optionalKey(Schema.Boolean),
    wokeByWake: Schema.optionalKey(Schema.Boolean),
    isolateWoke: Schema.optionalKey(Schema.Boolean),
    handleMs: Schema.optionalKey(Schema.Finite),
  }),
});
const CacheRefused = Schema.Struct({
  reply: Schema.Struct({ ok: Schema.Literal(false), error: CacheError }),
});
const annotateRefusal = (answer: unknown) =>
  Option.match(Schema.decodeUnknownOption(CacheRefused)(answer), {
    onNone: () => Effect.void,
    onSome: ({ reply }) => Effect.annotateCurrentSpan("cache.refused", refusalOf(reply.error)),
  });
const startedIn = (prefix: string, { isolate, setupMs }: EvaluatedSupervisor) => ({
  ...(isolate === undefined ? {} : { [`${prefix}.isolate`]: isolate }),
  ...(setupMs === undefined ? {} : { [`${prefix}.setup_ms`]: setupMs }),
});
const annotateCacheSupervisor = (reply: unknown) => {
  const answered = Schema.decodeUnknownOption(CacheAnswered)(reply);
  if (Option.isNone(answered))
    return Effect.gen(function* () {
      (yield* IsolateStarted)("unknown");
    });
  const { woke, wokeEarlier, wokeByWake, isolateWoke, instanceMs, isolateMs, colo, handleMs } =
    answered.value.supervisor;
  return Effect.gen(function* () {
    if (woke || wokeByWake === true) {
      const started = yield* IsolateStarted;
      started("supervisor");
      if (isolateWoke === undefined) started("unknown");
      else if (isolateWoke) started("supervisor-isolate");
    }
    yield* Effect.annotateCurrentSpan({
      "cache.supervisor.woke": woke || wokeByWake === true || wokeEarlier === true,
      ...(woke
        ? { "cache.supervisor.woke_by": "command" }
        : wokeByWake === true
          ? { "cache.supervisor.woke_by": "wake" }
          : wokeEarlier === true
            ? { "cache.supervisor.woke_by": "earlier" }
            : {}),
      "cache.supervisor.instance_ms": instanceMs,
      "cache.supervisor.isolate_ms": isolateMs,
      ...startedIn("cache.supervisor", answered.value.supervisor),
      "cache.supervisor.colo": colo,
      ...(handleMs === undefined ? {} : { "cache.supervisor.handle_ms": handleMs }),
    });
  });
};
const WakeAnswered = Schema.Struct({
  supervisor: EvaluatedSupervisor,
  isolateWoke: Schema.Boolean,
});
const annotateWake = (reply: unknown) =>
  Option.match(Schema.decodeUnknownOption(WakeAnswered)(reply), {
    onNone: () => Effect.void,
    onSome: ({ supervisor, isolateWoke }) =>
      Effect.annotateCurrentSpan({
        "executor.supervisor.cold": supervisor.woke,
        "executor.supervisor.isolate_cold": isolateWoke,
        "executor.supervisor.instance_ms": supervisor.instanceMs,
        ...startedIn("executor.supervisor", supervisor),
      }),
  });
const currentTrace = Effect.currentSpan.pipe(
  Effect.map((span) => span.traceId),
  Effect.option,
  Effect.map(Option.getOrUndefined),
);

const runnerBindings = Effect.gen(function* () {
  const environment = yield* Cloudflare.WorkerEnvironment;
  const credentials = yield* appCredentialOutbound;
  const blobs = yield* cloudBuildReader;
  const origin = yield* cloudOrigin.pipe(Effect.orDie);
  return (options: {
    readonly data: (app: string) => AppDataHost;
    readonly waitUntil: (task: Promise<unknown>) => void;
    readonly within?: AppRunnerHost["within"];
  }) =>
    Effect.gen(function* () {
      const read = cachedRuntimeBuilds(
        origin,
        {
          record: (build) =>
            loadCloudBuildRecord(build).pipe(Effect.provideService(BlobStore, blobs)),
          framework: (identity) =>
            loadCloudFramework(identity).pipe(Effect.provideService(BlobStore, blobs)),
        },
        (write) =>
          Effect.context<never>().pipe(
            Effect.flatMap((services) =>
              Effect.sync(() => options.waitUntil(Effect.runPromiseWith(services)(write))),
            ),
          ),
      );
      return serveAppRunner(
        makeAppRunner({
          loader: yield* Schema.decodeUnknownEffect(NativeLoader)(environment.AppDataLoader).pipe(
            Effect.orDie,
          ),
          outbound: yield* credentials.outbound,
          outboundGroup: credentials.outboundGroup,
          // external: Cloudflare refuses every call to a Durable Object for seconds once its requests queue for too long.
          cacheWrites: 2,
          credentialKey: credentials.key,
          remoteSessionKey: credentials.remoteSessionKey,
          data: options.data,
          waitUntil: options.waitUntil,
          ...(options.within === undefined ? {} : { within: options.within }),
        }),
        read,
      );
    });
});

const AppDataSupervisorLive = AppDataSupervisor.make(
  Effect.gen(function* () {
    yield* Cloudflare.WorkerLoader("AppDataLoader");
    const state = yield* Cloudflare.DurableObjectState;
    const environment = yield* Cloudflare.WorkerEnvironment;
    const credentials = yield* appCredentialOutbound;
    const runnerFor = yield* runnerBindings;
    const identity = yield* workerIdentity;
    return Effect.gen(function* () {
      const setupStartedAt = yield* Clock.currentTimeMillis;
      const loader = yield* Schema.decodeUnknownEffect(NativeLoader)(
        environment.AppDataLoader,
      ).pipe(Effect.orDie);
      const supervisors = yield* Schema.decodeUnknownEffect(NativeSupervisors)(
        environment.AppDataSupervisor,
      ).pipe(Effect.orDie);
      const serves = (app: string) => state.raw.id.equals(supervisors.idFromName(app));
      const supervisor = yield* makeFacetSupervisor(
        state.raw,
        loader,
        yield* credentials.outbound,
        serves,
        false,
        setupStartedAt,
      );
      const local: AppDataHost = {
        invoke: (input, load, elicit, controls) =>
          supervisor
            .invoke(input, load, elicit, controls)
            .pipe(Effect.withSpan("runtime.app.data.invoke")),
        cancel: (id) => supervisor.cancel(id),
        cache: (namespace, command) => supervisor.cache(namespace, command),
      };
      const waitUntil = (task: Promise<unknown>) => state.raw.waitUntil(task);
      const colo = () =>
        coloOf((lookup) => state.raw.waitUntil(Effect.runPromise(lookup)), environment);
      colo();
      const served: { runner?: ServedAppRunner } = {};
      const supervisorRunner = Effect.suspend(() =>
        served.runner === undefined
          ? runnerFor({
              data: () => local,
              waitUntil,
              within: { supervisor: { serves } },
            }).pipe(
              Effect.tap((runner) =>
                Effect.sync(() => {
                  served.runner = runner;
                }),
              ),
            )
          : Effect.succeed(served.runner),
      );
      return {
        build: () => Effect.succeed(identity),
        cache: (namespace: string, command: unknown, trace?: string, invocation?: string) =>
          supervisor.observedCache(namespace, command, trace, invocation).pipe(
            Effect.map(({ reply, supervisor: running, wokeEarlier, wokeByWake, isolateWoke }) => ({
              ...reply,
              supervisor: { ...running, wokeEarlier, wokeByWake, isolateWoke, colo: colo() },
            })),
          ),
        evaluated: supervisor.evaluated,
        stored: () => supervisor.stored,
        erase: () => supervisor.erase,
        restore: supervisor.restore,
        wake: supervisor.wake,
        invoke: (
          input: typeof FacetInvocation.Type,
          load: () => Promise<typeof FacetBundle.Type>,
          elicitation: ((input: unknown) => Promise<unknown>) | null = null,
          workflows: ((input: unknown) => Promise<unknown>) | null = null,
        ) =>
          supervisor.invoke(input, load, elicitation, workflows, { refusable: true }).pipe(
            withRemoteSpan(
              new Request("https://app-data.internal", {
                headers: { traceparent: input.headers.traceparent ?? "" },
              }),
              "runtime.app.data.invoke",
            ),
          ),
        cancel: (id: string) => supervisor.cancel(id),
        run: (invocation: string, capabilities: RemoteCapabilities) =>
          supervisorRunner.pipe(
            Effect.flatMap((runner) => runner.invoke(invocation, capabilities)),
          ),
        fetch: Effect.gen(function* () {
          const [response, socket] = yield* Cloudflare.upgrade();
          yield* supervisor.initial(socket.ws).pipe(Effect.orDie);
          return response;
        }),
        alarm: () => supervisor.recover.pipe(Effect.orDie),
        webSocketMessage: () => supervisor.enter(Effect.void),
        webSocketClose: (socket: Cloudflare.WebSocket) =>
          supervisor.enter(socket.close(1000, "Closed")),
        webSocketError: (socket: Cloudflare.WebSocket) =>
          supervisor.enter(socket.close(1011, "Reconnect")),
      };
    });
  }),
);

// external: an alarm a Durable Object set fires on whichever release is deployed; this release sets it again so the release that set it finds it still set when it is back.
const clusterAlarmRearmMillis = 2 * 60_000;

const AppClusterLive = AppCluster.make(
  Effect.gen(function* () {
    const state = yield* Cloudflare.DurableObjectState;
    return Effect.succeed({
      call: () => Effect.die(new Error("AppCluster serves nothing in this release")),
      facetAlarm: () => Effect.die(new Error("AppCluster serves nothing in this release")),
      alarm: () =>
        Effect.promise(() => state.raw.storage.setAlarm(Date.now() + clusterAlarmRearmMillis)),
    });
  }),
);

export default AppData.make(
  Effect.gen(function* () {
    if (globalThis.__ALCHEMY_RUNTIME__) return { main: import.meta.url };
    // external: Cloudflare's region placement proxy strips ctx.props on cross-colo loopback exports.default({ props }) globalOutbound fetches, which causes AppData.fetch to return 404.
    return {
      ...(yield* workerCode("AppData", import.meta.url, workerBuild("app-data"))),
      ...(yield* sampledCloudObservability),
      workersDev: false,
      compatibility: {
        date: "2026-09-08",
        flags: ["nodejs_compat", "no_brotli_content_encoding", "enable_request_signal"],
      },
      env: {
        ...(yield* telemetryBindings("AppData")),
        ...(yield* appOutboundBindings),
        ...(yield* sentryBindings("AppData")).env,
        ...(yield* identityBindings("AppData")),
        ...(yield* coloBindings),
        ...(yield* doLocationHintBinding),
      },
    };
  }),
  Effect.gen(function* () {
    const credentials = yield* appCredentialOutbound;
    const databases = yield* appDataSupervisors;
    const environment = yield* Cloudflare.WorkerEnvironment;
    // external: a binding naming this Worker's own script is checked against the live version, which lacks the class on the deploy that adds it, and Cloudflare refuses that deploy.
    yield* AppCluster;
    const runnerFor = yield* runnerBindings;
    const served: { runner?: ServedAppRunner } = {};
    const buildRunner = Effect.gen(function* () {
      const { waitUntil } = yield* Effect.promise(() => import("cloudflare:workers"));
      return yield* runnerFor({
        waitUntil,
        data: (app) => {
          const supervisor = cacheCalls(() =>
            databases.getByName(app, doLocationHintFromEnv(environment)),
          );
          let commands = 0;
          const invocation = crypto.randomUUID();
          const colo = () => coloOf((lookup) => waitUntil(Effect.runPromise(lookup)), environment);
          colo();
          return {
            invoke: (input, load, elicit, controls) =>
              atFreshObject(supervisor, (object) =>
                object.invoke(input, load, elicit, controls),
              ).pipe(Effect.provide(RuntimeContext.phantom), notStarted),
            cancel: (id) =>
              supervisor.current().cancel(id).pipe(Effect.provide(RuntimeContext.phantom)),
            wake: (reason) =>
              currentTrace.pipe(
                Effect.flatMap((trace) => supervisor.current().wake(trace, invocation)),
                Effect.tap(annotateWake),
                Effect.provide(RuntimeContext.phantom),
                owned("background", "runtime.cloud.wake", {
                  attributes: { "executor.wake.reason": reason },
                }),
              ),
            cache: (namespace, command) =>
              Schema.decodeUnknownEffect(CacheCommand)(command).pipe(
                Effect.tap((parsed) =>
                  Effect.annotateCurrentSpan({
                    "cache.operation": parsed.operation,
                    "cache.command.index": ++commands,
                    ...(parsed.operation === "acquire" && parsed.reads !== undefined
                      ? { "cache.reads": parsed.reads.length }
                      : {}),
                  }),
                ),
                Effect.flatMap((parsed) =>
                  currentTrace.pipe(
                    Effect.flatMap((trace) =>
                      supervisor.send(parsed.operation, (stub) =>
                        stub.cache(namespace, parsed, trace, invocation),
                      ),
                    ),
                  ),
                ),
                Effect.tap(annotateCacheSupervisor),
                Effect.tap(annotateRefusal),
                Effect.tap(() => Effect.annotateCurrentSpan("cache.caller.colo", colo())),
                Effect.provide(RuntimeContext.phantom),
                Effect.withSpan("runtime.cloud.cache", {
                  attributes: { "executor.app.id": app },
                }),
              ),
          };
        },
      });
    });
    const runner = Effect.suspend(() =>
      served.runner === undefined
        ? buildRunner.pipe(
            Effect.tap((built) =>
              Effect.sync(() => {
                served.runner = built;
              }),
            ),
          )
        : Effect.succeed(served.runner),
    );
    const identity = yield* workerIdentity;
    return {
      fetch: credentials.serve(Effect.succeed(HttpServerResponse.empty({ status: 404 }))),
      build: () => Effect.succeed(identity),
      invoke: (invocation: string, capabilities: RemoteCapabilities) =>
        runner.pipe(Effect.flatMap((served) => served.invoke(invocation, capabilities))),
      declare: (bundle: string, headers: Readonly<Record<string, string>>) =>
        runner.pipe(Effect.flatMap((served) => served.declare(bundle, headers))),
    };
  }).pipe(Effect.provide(Layer.mergeAll(AppDataSupervisorLive, AppClusterLive, cloudTelemetry))),
);
