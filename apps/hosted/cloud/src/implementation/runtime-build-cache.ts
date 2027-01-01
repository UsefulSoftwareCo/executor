import { type BuildId, RuntimeBuildUnavailable } from "@executor-js/sdk/core";
import {
  type FrameworkIdentity,
  linkWorkerBuild,
  type LoadedWorkerBuild,
  RetainedFramework,
  RetainedWorkerBuild,
} from "@executor-js/sdk/workerd";
import { Clock, Effect, FiberSet, Option, Schema, Struct } from "effect";
import {
  isolateBuildCacheBytes,
  isolateBuildCacheEntries,
  isolateBuildEntryOverhead,
  isolateBuildModuleOverhead,
} from "../contracts/builds.ts";
import { cachedAppCopyControl } from "../contracts/cached-copies.ts";

class BuildCacheFailed extends Schema.TaggedError<BuildCacheFailed>()("BuildCacheFailed", {}) {}
const cached = <A>(read: () => Promise<A>) =>
  Effect.tryPromise({ try: read, catch: () => new BuildCacheFailed() });
type Cache = Awaited<ReturnType<typeof caches.open>>;

const ExecutableWorkerBuild = RetainedWorkerBuild.mapFields(
  Struct.pick(["format", "mainModule", "modules", "framework", "database", "protocol"]),
);
type ExecutableWorkerBuild = typeof ExecutableWorkerBuild.Type;

type Entry =
  | { readonly record: ExecutableWorkerBuild; readonly bytes: number }
  | { readonly framework: RetainedFramework; readonly bytes: number };
const memory = new Map<string, Entry>();
// oxlint-disable-next-line executor/no-module-level-mutable-state -- isolate-wide cache of immutable, credential-free build code, shared by design
let accounted = 0;

const recordKey = (build: BuildId) => `build:${build}`;
const frameworkKey = (identity: FrameworkIdentity) => `framework:${identity.sha256}`;

const textBytes = (...texts: ReadonlyArray<string>) =>
  texts.reduce((total, text) => total + 2 * text.length, 0);
const modulesBytes = (modules: RetainedWorkerBuild["modules"]) =>
  Object.entries(modules).reduce(
    (total, [name, module]) =>
      total +
      isolateBuildModuleOverhead +
      textBytes(name) +
      (typeof module === "string"
        ? textBytes(module)
        : "js" in module
          ? textBytes(module.js)
          : module.wasm.byteLength),
    isolateBuildEntryOverhead,
  );

const executable = (record: RetainedWorkerBuild): ExecutableWorkerBuild => ({
  format: record.format,
  mainModule: record.mainModule,
  modules: record.modules,
  framework: record.framework,
  database: record.database,
  protocol: record.protocol,
});
const recordEntry = {
  value: (entry: Entry) => ("record" in entry ? entry.record : undefined),
  entry: (record: ExecutableWorkerBuild): Entry => ({
    record,
    bytes:
      modulesBytes(record.modules) +
      textBytes(record.mainModule, record.framework.version, record.framework.sha256),
  }),
};
const frameworkEntry = {
  value: (entry: Entry) => ("framework" in entry ? entry.framework : undefined),
  entry: (framework: RetainedFramework): Entry => ({
    framework,
    bytes: modulesBytes(framework.modules) + textBytes(framework.version, framework.sha256),
  }),
};

const recall = (key: string) => {
  const entry = memory.get(key);
  if (entry === undefined) return undefined;
  memory.delete(key);
  memory.set(key, entry);
  return entry;
};

const remember = (key: string, entry: Entry) => {
  if (entry.bytes > isolateBuildCacheBytes || memory.has(key)) return;
  memory.set(key, entry);
  accounted += entry.bytes;
  for (const [oldest, evicted] of memory) {
    if (accounted <= isolateBuildCacheBytes && memory.size <= isolateBuildCacheEntries) break;
    memory.delete(oldest);
    accounted -= evicted.bytes;
  }
};

const readTimeout = 10_000;

// external: Workers drop a cancelled invocation's pending work, so nothing in isolate scope may be awaited across invocations; only decoded values are shared.
const readOnce = <A, R>(
  key: string,
  part: { readonly value: (entry: Entry) => A | undefined; readonly entry: (value: A) => Entry },
  read: Effect.Effect<
    { readonly value: A; readonly source: "hit" | "miss" | "timeout" },
    RuntimeBuildUnavailable,
    R
  >,
  deadline: number,
) =>
  Effect.gen(function* () {
    const memorized = recall(key);
    const held = memorized === undefined ? undefined : part.value(memorized);
    if (memorized !== undefined && held !== undefined)
      return { value: held, source: "memory" as const, bytes: memorized.bytes };
    const left = deadline - (yield* Clock.currentTimeMillis);
    if (left <= 0) return yield* new RuntimeBuildUnavailable();
    const { value, source } = yield* read.pipe(
      Effect.timeoutOrElse({
        duration: left,
        orElse: () => Effect.fail(new RuntimeBuildUnavailable()),
      }),
    );
    const entry = part.entry(value);
    remember(key, entry);
    return { value, source, bytes: entry.bytes };
  });

const recordUrl = (origin: string, build: BuildId) =>
  new URL(`/_executor/runtime-build-cache/${encodeURIComponent(build)}`, origin).href;
const frameworkUrl = (origin: string, identity: FrameworkIdentity) =>
  new URL(
    `/_executor/runtime-framework-cache/${encodeURIComponent(`${identity.version}-${identity.sha256}`)}`,
    origin,
  ).href;
const openCache = cached(() => caches.open("executor-private-runtime-builds-v1")).pipe(
  Effect.catchTag("BuildCacheFailed", () => Effect.succeed(undefined)),
);

const retainedFrameworkControl = "public, max-age=31536000";

const encodedRecord = Schema.fromJsonString(ExecutableWorkerBuild);
const encodedFramework = Schema.fromJsonString(RetainedFramework);

const writeCache = <A>(
  cache: Cache,
  url: string,
  part: "record" | "framework",
  schema: Schema.Codec<A, string>,
  value: A,
) =>
  Effect.gen(function* () {
    yield* Effect.annotateCurrentSpan("executor.build.cache_write", "failed");
    const body = yield* Schema.encodeEffect(schema)(value);
    yield* cached(() =>
      cache.put(
        url,
        new Response(body, {
          headers: {
            "content-type": "application/json",
            "cache-control": part === "record" ? cachedAppCopyControl : retainedFrameworkControl,
          },
        }),
      ),
    );
    yield* Effect.annotateCurrentSpan("executor.build.cache_write", "stored");
  }).pipe(
    Effect.catchTags({
      BuildCacheFailed: () => Effect.logWarning("Runtime build cache write failed"),
      SchemaError: () => Effect.logWarning("Runtime build cache encoding failed"),
    }),
    Effect.withSpan("runtime.cloud.build.cache_write", {
      attributes: { "executor.build.cache_part": part },
    }),
  );

const cacheLookupMillis = 1_000;
const answeredInTime = Effect.timeoutOption(cacheLookupMillis);
const sourceAttribute = {
  record: "executor.build.cache",
  framework: "executor.build.framework_cache",
} as const;

const lookUp = (url: string) =>
  Effect.gen(function* () {
    const cache = yield* openCache;
    if (cache === undefined) return { cache, text: undefined };
    const text = yield* cached(() => cache.match(url)).pipe(
      Effect.flatMap((response) =>
        response === undefined ? Effect.succeed(undefined) : cached(() => response.text()),
      ),
      Effect.catchTag("BuildCacheFailed", () => Effect.succeed(undefined)),
    );
    return { cache, text };
  }).pipe(answeredInTime);

const throughCache = <A, E, R>(
  url: string,
  part: "record" | "framework",
  schema: Schema.Codec<A, string>,
  load: Effect.Effect<A, E, R>,
  background: (write: Effect.Effect<void>) => Effect.Effect<void>,
) =>
  Effect.gen(function* () {
    const answer = yield* lookUp(url);
    if (Option.isNone(answer)) {
      yield* Effect.annotateCurrentSpan(sourceAttribute[part], "timeout");
      return { value: yield* load, source: "timeout" as const };
    }
    const { cache, text } = answer.value;
    const hit =
      text === undefined
        ? undefined
        : yield* Schema.decodeUnknownEffect(schema)(text).pipe(
            Effect.catchTag("SchemaError", () => Effect.succeed(undefined)),
          );
    if (hit !== undefined) return { value: hit, source: "hit" as const };
    const value = yield* load;
    if (cache !== undefined) yield* background(writeCache(cache, url, part, schema, value));
    return { value, source: "miss" as const };
  });

export const cacheRuntimeBuild = (
  writes: FiberSet.FiberSet,
  origin: string,
  build: BuildId,
  stored: { readonly record: RetainedWorkerBuild; readonly framework: RetainedFramework },
) =>
  Effect.gen(function* () {
    const url = frameworkUrl(origin, stored.framework);
    const answer = yield* Effect.gen(function* () {
      const cache = yield* openCache;
      if (cache === undefined) return undefined;
      const held = yield* cached(() => cache.match(url)).pipe(
        Effect.tap((response) => Effect.sync(() => response?.body?.cancel())),
        Effect.map((response) => response !== undefined),
        Effect.catchTag("BuildCacheFailed", () => Effect.succeed(false)),
      );
      return { cache, held };
    }).pipe(answeredInTime);
    if (Option.isNone(answer) || answer.value === undefined) return;
    const { cache, held } = answer.value;
    yield* FiberSet.run(
      writes,
      writeCache(
        cache,
        recordUrl(origin, build),
        "record",
        encodedRecord,
        executable(stored.record),
      ),
    );
    if (!held)
      yield* FiberSet.run(
        writes,
        writeCache(cache, url, "framework", encodedFramework, stored.framework),
      );
  });

export const cachedRuntimeBuilds = <R>(
  origin: string,
  load: {
    readonly record: (
      build: BuildId,
    ) => Effect.Effect<RetainedWorkerBuild, RuntimeBuildUnavailable, R>;
    readonly framework: (
      identity: FrameworkIdentity,
    ) => Effect.Effect<RetainedFramework, RuntimeBuildUnavailable, R>;
  },
  background: (write: Effect.Effect<void>) => Effect.Effect<void>,
) => {
  const framework = (identity: FrameworkIdentity, deadline: number) =>
    Effect.gen(function* () {
      yield* Effect.annotateCurrentSpan(
        "executor.build.framework",
        `${identity.version}-${identity.sha256}`,
      );
      const { value, source } = yield* readOnce(
        frameworkKey(identity),
        frameworkEntry,
        throughCache(
          frameworkUrl(origin, identity),
          "framework",
          encodedFramework,
          load.framework(identity),
          background,
        ),
        deadline,
      );
      yield* Effect.annotateCurrentSpan(sourceAttribute.framework, source);
      return value;
    });
  return (build: BuildId): Effect.Effect<LoadedWorkerBuild, RuntimeBuildUnavailable, R> =>
    Effect.gen(function* () {
      const deadline = (yield* Clock.currentTimeMillis) + readTimeout;
      const { value, source, bytes } = yield* readOnce(
        recordKey(build),
        recordEntry,
        throughCache(
          recordUrl(origin, build),
          "record",
          encodedRecord,
          load.record(build).pipe(Effect.map(executable)),
          background,
        ),
        deadline,
      );
      yield* Effect.annotateCurrentSpan({
        "executor.build.id": build,
        [sourceAttribute.record]: source,
        "executor.build.record_accounted_bytes": bytes,
      });
      return yield* linkWorkerBuild(value, (identity) => framework(identity, deadline));
    }).pipe(
      Effect.tap(() =>
        Effect.annotateCurrentSpan({
          "executor.build.isolate_accounted_bytes": accounted,
          "executor.build.isolate_entries": memory.size,
        }),
      ),
      Effect.withSpan("runtime.cloud.build.cached"),
    );
};
