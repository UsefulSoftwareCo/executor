import { traceHeaders } from "@executor-js/telemetry";
import {
  BlobStoreError,
  BuildId,
  PrefetchedCacheEntry,
  type CachePrefetchEntry,
  type CachePrefetcherShape,
  RuntimeBuildFailed,
  BuildMemoryExceeded,
  RuntimeProtocolUnsupported,
  describeBuildCause,
  RuntimeAppsDependencyMissing,
  ownsDatabase,
  runtimeAdapter,
} from "@executor-js/sdk/core";
import {
  appRuntime,
  assembleWorkerBundle,
  withUnpackedFiles,
  declarationFailed,
  RemoteAnswer,
  remoteAppRunner,
  RunnerUnanswered,
  runsInFacet,
  type AppInvocation,
} from "@executor-js/sdk/workerd";
import { HostRequirementsError, DeclaredRequirements, HostResponse } from "apps/contracts";
import { RuntimeContext } from "alchemy";
import * as Cloudflare from "alchemy/Cloudflare";
import { Effect, FiberSet, Option, Schema } from "effect";
import { leanAfterMemory, stoppedForMemory } from "../implementation/lean-retry.ts";
import { dataChanges } from "../implementation/data-changes.ts";
import {
  DeliveryTry,
  notStarted,
  sentOnce,
  singleTry,
  webhookRetries,
} from "../implementation/webhook-retry.ts";
import { runtimeActor } from "../implementation/runtime-actor.ts";
import { cacheRuntimeBuild, cachedRuntimeBuilds } from "../implementation/runtime-build-cache.ts";
import type { DurableObjectNamespace } from "@cloudflare/workers-types";
import { CloudCompileResult } from "../contracts/builds.ts";
import { AppCompiler } from "./compiler.ts";
import { AppData } from "./app-data-worker.ts";
import { CurrentRequest } from "./served-request.ts";
import { doLocationHintFromEnv } from "./location-hint.ts";
import type { AppDataSupervisor } from "./app-data.ts";
import {
  loadCloudBuildRecord,
  loadCloudFramework,
  retainCloudBuild,
  cloudBuildAsset,
} from "../implementation/build-storage.ts";

const failed = (stage: RuntimeBuildFailed["stage"], cause: unknown) =>
  new RuntimeBuildFailed({ stage, message: describeBuildCause(cause) });
const compilerDeadline = "50 seconds";
const compilerDidNotAnswer = Effect.annotateCurrentSpan(
  "build.compiler_deadline_exceeded",
  true,
).pipe(
  Effect.andThen(
    Effect.fail(
      new RuntimeBuildFailed({
        stage: "compile",
        message: `The compiler did not answer within ${compilerDeadline}. No new version was activated; deploy again.`,
        unanswered: true,
      }),
    ),
  ),
);
const withActor = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.flatMap(runtimeActor, (actor) => Effect.annotateSpans(effect, actor));
const NativeNamespace = Schema.declare(
  (value): value is Pick<DurableObjectNamespace, "getByName"> =>
    typeof value === "object" &&
    value !== null &&
    "getByName" in value &&
    typeof value.getByName === "function",
);

const SupervisorRun = Schema.UndefinedOr(RemoteAnswer);

const currentTrace = Effect.currentSpan.pipe(
  Effect.map((span) => span.traceId),
  Effect.option,
  Effect.map(Option.getOrUndefined),
);

const outboundGroups = new WeakMap<object, string>();
const outboundGroup = (unserved: object) =>
  Effect.map(CurrentRequest, (request) => {
    const key = request ?? unserved;
    const known = outboundGroups.get(key);
    if (known !== undefined) return known;
    const named = crypto.randomUUID();
    outboundGroups.set(key, named);
    return named;
  });

const PrefetchedRead = Schema.Struct({
  ok: Schema.Literal(true),
  value: Schema.NonEmptyArray(Schema.NullOr(PrefetchedCacheEntry)),
});

export const cloudCachePrefetcher = Effect.fn(function* (
  databases: Cloudflare.DurableObject<AppDataSupervisor>,
) {
  const location = doLocationHintFromEnv(yield* Cloudflare.WorkerEnvironment);
  const prefetcher: CachePrefetcherShape = {
    prefetch: (app, namespace, hint) =>
      Effect.gen(function* () {
        const trace = yield* currentTrace;
        const reply = yield* databases
          .getByName(app, location)
          .cache(namespace, { operation: "read", keys: hint.keys }, trace)
          .pipe(Effect.provide(RuntimeContext.phantom));
        const entries = (yield* Schema.decodeUnknownEffect(PrefetchedRead)(reply)).value;
        if (entries.length !== hint.keys.length) return undefined;
        let hits = 0;
        for (const entry of entries) if (entry !== null) hits += 1;
        yield* Effect.annotateCurrentSpan({
          "cache.prefetch.found": hits > 0,
          "cache.prefetch.hits": hits,
        });
        const prefetched: CachePrefetchEntry = {
          app,
          namespace,
          keys: hint.keys,
          entries,
        };
        return prefetched;
      }).pipe(
        Effect.catch(() =>
          Effect.annotateCurrentSpan("cache.prefetch.failed", true).pipe(Effect.as(undefined)),
        ),
        Effect.withSpan("runtime.cloud.cache.prefetch", {
          attributes: { "executor.app.id": app, "cache.prefetch.keys": hint.keys.length },
        }),
      ),
  };
  return prefetcher;
});

export const cloudRuntime = Effect.fn(function* (
  origin: string,
  databases: Cloudflare.DurableObject<AppDataSupervisor>,
) {
  const compiler = yield* Cloudflare.Workers.bindWorker(AppCompiler);
  const appData = yield* Cloudflare.Workers.bindWorker(AppData);
  const environment = yield* Cloudflare.WorkerEnvironment;
  const retryDelivery = webhookRetries();
  return Effect.gen(function* () {
    const runner = remoteAppRunner({
      invoke: (invocation, capabilities) => appData.invoke(invocation, capabilities),
      declare: (bundle, headers) => appData.declare(bundle, headers),
    });
    const supervised = ({ app, command }: Pick<AppInvocation, "app" | "command">) =>
      remoteAppRunner({
        invoke: (invocation, capabilities) =>
          databases
            .getByName(app, doLocationHintFromEnv(environment))
            .run(invocation, capabilities)
            .pipe(
              Effect.provide(RuntimeContext.phantom),
              (call) => (command.operation === "webhook-handle" ? notStarted(call) : call),
              Effect.flatMap(Schema.decodeUnknownEffect(SupervisorRun)),
              Effect.flatMap((reply) =>
                reply === undefined
                  ? Effect.annotateCurrentSpan(
                      "executor.runner.fallback",
                      "supervisor-without-run",
                    ).pipe(Effect.andThen(appData.invoke(invocation, capabilities)))
                  : Effect.succeed(reply),
              ),
            ),
        declare: (bundle, headers) => appData.declare(bundle, headers),
      });
    const deliver = <A, E, R>({ command }: AppInvocation, call: Effect.Effect<A, E, R>) =>
      command.operation === "webhook-handle" && sentOnce(command.request.headers)
        ? Effect.flatMap(DeliveryTry, (kind) =>
            kind === "retries"
              ? retryDelivery(command.request.body.length, call)
              : singleTry(kind)(call),
          )
        : call;
    const unserved = {};
    const warming = yield* FiberSet.make();
    yield* Effect.addFinalizer(() =>
      FiberSet.awaitEmpty(warming).pipe(Effect.timeoutOption("2 seconds"), Effect.asVoid),
    );
    const load = cachedRuntimeBuilds(
      origin,
      {
        record: (build) => loadCloudBuildRecord(build).pipe(Effect.provide(RuntimeContext.phantom)),
        framework: (identity) =>
          loadCloudFramework(identity).pipe(Effect.provide(RuntimeContext.phantom)),
      },
      (write) => FiberSet.run(warming, write).pipe(Effect.asVoid),
    );
    const runtime = yield* appRuntime({
      name: "runtime.cloud",
      actor: runtimeActor,
      loadBuild: load,
      invoke: (invocation, capabilities) =>
        withActor(
          runsInFacet(invocation)
            ? deliver(invocation, supervised(invocation).invoke(invocation, capabilities))
            : Effect.flatMap(outboundGroup(unserved), (group) =>
                runner.invoke({ ...invocation, outboundGroup: group }, capabilities),
              ),
        ),
      build: ({ files, public: publicPaths = [], unpacked, retain = true }) =>
        withActor(
          Effect.gen(function* () {
            const headers = Object.fromEntries(Object.entries(yield* traceHeaders));
            const compile = (lean: boolean) =>
              compiler.compile(files, publicPaths, headers, ...(lean ? [true] : [])).pipe(
                Effect.timeoutOrElse({
                  duration: compilerDeadline,
                  orElse: () => compilerDidNotAnswer,
                }),
                Effect.catchTag("RpcCallError", (error) => {
                  const cause = error.cause;
                  return Effect.fail(
                    cause instanceof Error && stoppedForMemory(cause.message, lean)
                      ? new BuildMemoryExceeded()
                      : new RuntimeBuildFailed({
                          stage: "compile",
                          message: describeBuildCause(cause instanceof Error ? cause : error),
                          unanswered: true,
                        }),
                  );
                }),
              );
            const result = yield* leanAfterMemory(compile).pipe(
              Effect.flatMap(Schema.decodeUnknownEffect(CloudCompileResult)),
              Effect.catchTag("SchemaError", (cause) => Effect.fail(failed("compile", cause))),
              Effect.withSpan("runtime.cloud.compiler.request"),
            );
            if (!result.ok) return yield* Effect.fail(result.error);
            const { framework, ui, protocol, sourceMap } = result.value;
            const bundle = withUnpackedFiles(result.value.bundle, files, unpacked);
            const build = BuildId.make(`bld_${crypto.randomUUID()}`);
            const requirements = yield* runner
              .declare({ ...assembleWorkerBundle(bundle, framework), protocol }, headers)
              .pipe(
                Effect.flatMap(Schema.decodeUnknownEffect(HostResponse)),
                Effect.flatMap((envelope) =>
                  envelope.ok
                    ? Schema.decodeUnknownEffect(DeclaredRequirements)(envelope.value)
                    : Schema.decodeUnknownEffect(HostRequirementsError)(envelope.error).pipe(
                        Effect.flatMap(Effect.fail),
                      ),
                ),
                Effect.mapError((cause) =>
                  cause instanceof RunnerUnanswered
                    ? declarationFailed(
                        cause.failure,
                        { mainModule: bundle.mainModule, sourceMap, files },
                        true,
                      )
                    : declarationFailed(cause, { mainModule: bundle.mainModule, sourceMap, files }),
                ),
                Effect.withSpan("runtime.cloud.requirements"),
              );
            if (!retain) return { build, requirements };
            const stored = yield* retainCloudBuild(
              build,
              { ...bundle, database: ownsDatabase(requirements), protocol },
              framework,
              ui,
            ).pipe(Effect.provide(RuntimeContext.phantom));
            yield* cacheRuntimeBuild(warming, origin, build, stored);
            const assets = stored.record.ui;
            return { build, requirements, ...(assets === undefined ? {} : { ui: assets }) };
          }).pipe(
            Effect.tapError((error) =>
              Effect.annotateCurrentSpan({
                "build.stage": Schema.is(BlobStoreError)(error)
                  ? "retain"
                  : Schema.is(BuildMemoryExceeded)(error)
                    ? "compile"
                    : Schema.is(RuntimeProtocolUnsupported)(error)
                      ? "protocol"
                      : Schema.is(RuntimeAppsDependencyMissing)(error)
                        ? "dependencies"
                        : error.stage,
                "build.error": error._tag,
              }),
            ),
          ),
        ),
      asset: ({ build, path }) =>
        cloudBuildAsset(build, path).pipe(Effect.provide(RuntimeContext.phantom)),
      changes: (app) =>
        dataChanges(Schema.decodeUnknownSync(NativeNamespace)(environment.AppDataSupervisor), app),
    });
    return runtimeAdapter(runtime);
  });
});
