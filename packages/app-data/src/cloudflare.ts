import { retireMethod, WorkerBundle, workerModules } from "./contracts/worker-bundle.ts";
import type {
  DurableObjectState,
  Fetcher,
  WorkerLoader,
  WorkerLoaderWorkerCode,
  WebSocket,
} from "@cloudflare/workers-types";
import { Clock, Deferred, Effect, Exit, Predicate, Result, Schema, Semaphore } from "effect";
import { fingerprint } from "./implementation/fingerprint.ts";
import { type DataFailure, SupervisorFailed } from "./contracts/data-failure.ts";
import { platformFailure } from "./implementation/platform-failure.ts";
import { answersLeaveMs, longestWaitMs, maxCallsInOneLife } from "./contracts/call-turns.ts";
import { callTurns } from "./implementation/call-turns.ts";
import { HostApiCheck } from "./contracts/host-api.ts";
import { CacheCommand, CacheError, CacheReply } from "@executor-js/app-cache/contracts";
import { holdLeases } from "@executor-js/app-cache";
import { discardsEvaluated } from "@executor-js/app-cache/changes";
import { refusalOf, sqliteCache } from "@executor-js/app-cache/sqlite";
import { evaluatedStore } from "./implementation/evaluated.ts";
import { facetErasure } from "./implementation/facet-erasure.ts";
import type {
  EvaluatedChanged,
  EvaluatedEntry,
  EvaluatedSupervisor,
  EvaluatedWritten,
} from "./contracts/evaluated.ts";

export type { StoredData } from "./implementation/facet-erasure.ts";
export const FacetBundle = WorkerBundle;
export const FacetInvocation = Schema.Struct({
  id: Schema.NonEmptyString,
  app: Schema.NonEmptyString,
  identity: Schema.NonEmptyString,
  body: Schema.String,
  cacheNamespace: Schema.optionalKey(Schema.String),
  hostApi: Schema.optionalKey(HostApiCheck),
  write: Schema.Boolean,
  concurrent: Schema.Boolean,
  headers: Schema.Record(Schema.String, Schema.String),
});
export const FacetResult = Schema.Struct({
  value: Schema.Json,
  revision: Schema.Int,
  cacheChanged: Schema.optionalKey(Schema.Boolean),
  resent: Schema.optionalKey(Schema.Literal(true)),
  timing: Schema.optionalKey(
    Schema.Struct({
      elapsedMs: Schema.Finite,
      waitMs: Schema.Finite,
      started: Schema.optionalKey(
        Schema.Array(
          Schema.Literals(["supervisor", "supervisor-isolate", "facet", "facet-worker"]),
        ),
      ),
    }),
  ),
});
interface FacetStarts {
  facet: boolean;
  worker: boolean;
  recycled: boolean;
}
const facetStop = {
  replaced: "Execution context changed",
  recycled: "Fresh subrequest allowance",
  cancelled: "App invocation cancelled",
  unloaded: "Unloaded by the app Worker limit",
} as const;
const facetStops = Object.values(facetStop);
const failed = (kind: DataFailure) => new SupervisorFailed({ reason: "storage", kind });
const resetByCloudflare = (cause: unknown) =>
  cause instanceof Error &&
  Predicate.hasProperty(cause, "durableObjectReset") &&
  cause.durableObjectReset === true;
const socketFailed = () => failed("socket");
const facetFailed = (cause: unknown) =>
  failed(
    failedColdStart(cause)
      ? "cold-start"
      : (platformFailure(describe(cause)) ??
          (facetStops.some((stop) => describe(cause).includes(stop)) ? "stopped" : "unrecognized")),
  );

const refused = (why: "full" | "storage" | "late" | "ending") =>
  Effect.andThen(
    Effect.annotateCurrentSpan("executor.supervisor.refused", why),
    Effect.fail(
      why === "ending"
        ? new SupervisorFailed({ reason: "storage", kind: "turned-away", ending: true })
        : failed("turned-away"),
    ),
  );

const retired = new Map<string, string>();
// oxlint-disable-next-line executor/no-module-level-mutable-state -- marks this isolate's cold-start failures; it carries no request data
let coldStartToken: string | undefined;
const coldStartFailure = () => (coldStartToken ??= `Worker cold start ${crypto.randomUUID()}`);
const describe = (cause: unknown) =>
  cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause);

export const loadWorker = (
  loader: Pick<WorkerLoader, "get">,
  name: string,
  code: () => Promise<WorkerLoaderWorkerCode>,
) => {
  const current = retired.get(name) ?? name;
  const worker = loader.get(current, async () => {
    try {
      return await code();
    } catch (cause) {
      if ((retired.get(name) ?? name) === current)
        retired.set(name, `${name}~${crypto.randomUUID()}`);
      throw new Error(`${coldStartFailure()} failed: ${describe(cause)}`);
    }
  });
  return { worker, current };
};
export const workerName = (name: string) => retired.get(name) ?? name;

const unloadedWorker = {
  mainModule: "retire.js",
  modules: {
    "retire.js": `import * as workers from "cloudflare:workers";
export default class extends workers.WorkerEntrypoint {
  ${retireMethod}
}`,
  },
  compatibilityDate: "2026-07-30",
};
const Retirable = Schema.declare(
  (value): value is { retire: () => Promise<false | ReadableStream<Uint8Array>> } =>
    ((typeof value === "object" && value !== null) || typeof value === "function") &&
    "retire" in value &&
    typeof value.retire === "function",
);
export const replaceWorker = (name: string) => {
  retired.set(name, `${name}~${crypto.randomUUID()}`);
};
export const unloadWorker = (loader: Pick<WorkerLoader, "get">, name: string) =>
  unloadLoaded(loader, workerName(name));
const unloadLoaded = async (loader: Pick<WorkerLoader, "get">, loaded: string) => {
  const worker = loader.get(loaded, async () => unloadedWorker);
  const entry = Schema.decodeUnknownSync(Retirable)(worker.getEntrypoint());
  const retirement = await entry.retire();
  if (retirement === false) return false;
  await retirement.pipeTo(new WritableStream());
  return true;
};
export const failedColdStart = (cause: unknown) =>
  coldStartToken !== undefined && describe(cause).includes(coldStartToken);

const FacetEntrypoint = Schema.declare(
  (
    value,
  ): value is {
    invoke: (
      id: string,
      body: string,
      headers: Readonly<Record<string, string>>,
      elicitation: ((input: unknown) => Promise<unknown>) | null,
      workflows: ((input: unknown) => Promise<unknown>) | null,
      cache: ((input: unknown) => Promise<unknown>) | null,
    ) => Promise<unknown>;
    finish?: (id: string) => Promise<void>;
    cancel: (id: string) => Promise<void>;
  } =>
    typeof value === "object" &&
    value !== null &&
    "invoke" in value &&
    typeof value.invoke === "function" &&
    "cancel" in value &&
    typeof value.cancel === "function",
);

const loadedFacets = new Map<string, { readonly name: string; readonly loaded: string }>();

// oxlint-disable-next-line executor/no-module-level-mutable-state -- one timestamp per isolate; it carries no request data
let isolateStartedAt: number | undefined;
// oxlint-disable-next-line executor/no-module-level-mutable-state -- one random name per isolate; it carries no request data
let isolateId: string | undefined;
const isolateName = () => (isolateId ??= crypto.randomUUID());

export const makeFacetSupervisor = (
  state: DurableObjectState,
  loader: Pick<WorkerLoader, "get">,
  globalOutbound: (app: string, hostApi: HostApiCheck | undefined) => Fetcher,
  serves: (app: string) => boolean,
  unloadReplacedFacets = false,
  setupStartedAt?: number,
) =>
  Effect.gen(function* () {
    const metadata = yield* Semaphore.make(1);
    const startedAt = yield* Clock.currentTimeMillis;
    const setup: { readonly setupMs?: number } =
      setupStartedAt === undefined ? {} : { setupMs: Math.max(0, startedAt - setupStartedAt) };
    const firstInIsolate = isolateStartedAt === undefined;
    const isolateStarted = (isolateStartedAt ??= startedAt);
    let received = 0;
    let wokenBy: string | undefined;
    let wokenByWakeOf: string | undefined;
    const enter = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.suspend(() => {
        received += 1;
        return effect;
      });
    const runningIn = (trace?: string, invocation?: string, wake = false) =>
      Clock.currentTimeMillis.pipe(
        Effect.map((now) => {
          const woke = received++ === 0;
          if (woke) {
            wokenBy = trace;
            wokenByWakeOf = wake ? invocation : undefined;
          }
          const supervisor: EvaluatedSupervisor = {
            woke,
            instanceMs: now - startedAt,
            isolateMs: now - isolateStarted,
            isolate: isolateName(),
            ...setup,
          };
          const wokeEarlier = !woke && trace !== undefined && trace === wokenBy;
          const wokeByWake =
            !woke && !wake && invocation !== undefined && invocation === wokenByWakeOf;
          return {
            supervisor,
            wokeEarlier,
            wokeByWake,
            isolateWoke: (woke || wokeByWake) && firstInIsolate,
          };
        }),
      );
    const admission = { running: 0, identity: "", alone: false };
    let finishing = 0;
    let finished = Promise.resolve();
    let settle = () => {};
    let wake = yield* Deferred.make<void>();
    let reset = false;
    const tryEnter = (identity: string, concurrent: boolean) => {
      const joins =
        concurrent && !admission.alone && admission.running > 0 && admission.identity === identity;
      if (!reset && !joins && admission.running > 0) return wake;
      admission.running += 1;
      admission.identity = identity;
      admission.alone = !concurrent;
      return undefined;
    };
    const leave = Effect.gen(function* () {
      admission.running -= 1;
      if (admission.running === 0) admission.alone = false;
      const woken = wake;
      wake = yield* Deferred.make<void>();
      yield* Deferred.succeed(woken, undefined);
    });
    const storageWaits = new Set<() => void>();
    // external: when an object's code is updated, Cloudflare resets its storage, but ends the object only at its next write. Until then every new call still reaches the object that can't run one any more.
    const storageFailed = (cause: unknown) => {
      if (!reset && resetByCloudflare(cause)) {
        reset = true;
        turns.open();
        Deferred.doneUnsafe(wake, Effect.void);
        for (const end of storageWaits) end();
        state.waitUntil(
          new Promise((resolve) => setTimeout(resolve, answersLeaveMs)).then(() =>
            state.abort(cause instanceof Error ? cause.message : undefined),
          ),
        );
      }
      return failed("storage");
    };
    const fromStorage = <A>(work: () => Promise<A>) =>
      Effect.callback<A, SupervisorFailed>((resume) => {
        const end = () => resume(Effect.fail(failed("storage")));
        if (reset) return end();
        storageWaits.add(end);
        new Promise<A>((resolve) => resolve(work())).then(
          (value) => {
            storageWaits.delete(end);
            resume(Effect.succeed(value));
          },
          (cause) => {
            storageWaits.delete(end);
            resume(Effect.fail(storageFailed(cause)));
          },
        );
        return Effect.sync(() => void storageWaits.delete(end));
      });
    const turns = callTurns(() =>
      Effect.runPromise(Effect.ignore(fromStorage(() => state.storage.sync()))),
    );
    const admit = (identity: string, concurrent: boolean) =>
      Effect.gen(function* () {
        for (;;) {
          const { signal, place } = yield* Effect.acquireRelease(
            Effect.sync(() => {
              const signal = tryEnter(identity, concurrent);
              return { signal, place: signal === undefined ? turns.join() : undefined };
            }),
            ({ place }) =>
              place === undefined ? Effect.void : Effect.andThen(Effect.sync(place.pass), leave),
          );
          if (place !== undefined) return place;
          if (signal !== undefined) yield* Deferred.await(signal);
        }
      });
    let inFacet = 0;
    let callsInLife = 0;
    const evaluated = evaluatedStore(state.storage);
    const cached = sqliteCache(state.storage);
    const store = (namespace: string, command: unknown) =>
      cached(namespace, command).pipe(
        Effect.tap(({ replaced, expiredReadableUntil }) =>
          (replaced || discardsEvaluated(command)
            ? Clock.currentTimeMillis
            : Effect.succeed(expiredReadableUntil)
          ).pipe(
            Effect.flatMap((at) => (at === null ? Effect.void : evaluated.changed(at))),
            Effect.mapError(() => new CacheError({ reason: "storage" })),
          ),
        ),
        Effect.map(({ reply }) => reply),
      );
    const cache = (namespace: string, command: unknown) =>
      store(namespace, command).pipe(
        Effect.match({
          onSuccess: (value) => ({ ok: true as const, value }),
          onFailure: (error) => ({ ok: false as const, error }),
        }),
        Effect.flatMap(Schema.encodeEffect(CacheReply)),
        Effect.orDie,
      );
    let writes = 0;
    let writers = 0;
    let marked = false;
    const calls = new Map<
      string,
      { cancel: Deferred.Deferred<void>; done: Deferred.Deferred<void> }
    >();
    const unloadReplaced = (replaced: { readonly name: string; readonly loaded: string }) =>
      Effect.promise(() => unloadLoaded(loader, replaced.loaded)).pipe(
        Effect.timeoutOption("10 seconds"),
        Effect.flatMap((settled) =>
          settled._tag === "None" && workerName(replaced.name) === replaced.loaded
            ? Effect.sync(() => replaceWorker(replaced.name))
            : Effect.void,
        ),
        Effect.catchCause(() => Effect.void),
      );
    let active: string | undefined;
    const acquire = (
      invocation: typeof FacetInvocation.Type,
      load: () => Promise<typeof FacetBundle.Type>,
      starts: FacetStarts,
    ) =>
      Effect.gen(function* () {
        const supervisor = state.id.toString();
        const name = `${supervisor}:${invocation.identity}`;
        const loaded = workerName(name);
        callsInLife += 1;
        if (active !== loaded) {
          state.facets.abort("data", facetStop.replaced);
          active = loaded;
          callsInLife = 1;
        } else if (
          inFacet === 1 &&
          finishing === 0 &&
          (admission.running === 1 || callsInLife > maxCallsInOneLife)
        ) {
          // Cloudflare counts a facet's subrequests over the facet's whole life, not per call
          // (cloudflare/workerd#7572), so a facet kept running across calls runs out of them and
          // every later request fails until it restarts. A call that finds the facet idle, with no
          // call or release running in it, restarts it and gets the full allowance a Worker
          // invocation has. Calls that overlap it share that allowance, and so do up to a hundred
          // that wait for their turn meanwhile.
          state.facets.abort("data", facetStop.recycled);
          starts.recycled = true;
          callsInLife = 1;
        }
        if (!unloadReplacedFacets) return yield* select(name, invocation, load, starts);
        const replaced = loadedFacets.get(supervisor);
        loadedFacets.set(supervisor, { name, loaded });
        if (replaced !== undefined && replaced.loaded !== loaded) yield* unloadReplaced(replaced);
        return yield* select(name, invocation, load, starts);
      });
    const select = (
      name: string,
      invocation: Pick<typeof FacetInvocation.Type, "app" | "hostApi">,
      load: () => Promise<typeof FacetBundle.Type>,
      starts: FacetStarts,
    ) =>
      Effect.try({
        try: () =>
          Schema.decodeUnknownSync(FacetEntrypoint)(
            state.facets.get("data", () => {
              starts.facet = true;
              const { worker } = loadWorker(loader, name, async () => {
                starts.worker = true;
                const bundle = Schema.decodeUnknownSync(Schema.toType(FacetBundle))(await load());
                return {
                  ...bundle,
                  modules: workerModules(bundle.modules),
                  compatibilityDate: "2026-07-30",
                  compatibilityFlags: ["nodejs_compat", "no_brotli_content_encoding"],
                  globalOutbound: globalOutbound(invocation.app, invocation.hostApi),
                };
              });
              return { class: worker.getDurableObjectClass("ExecutorAppData") };
            }),
          ),
        catch: facetFailed,
      });
    const revision = fromStorage(() => state.storage.get("revision")).pipe(
      Effect.flatMap((value) =>
        value === undefined
          ? Effect.succeed(0)
          : Schema.decodeUnknownEffect(Schema.Int)(value).pipe(Effect.mapError(storageFailed)),
      ),
    );
    const pending = fromStorage(() => state.storage.get("pending")).pipe(
      Effect.flatMap((value) =>
        value === undefined
          ? Effect.succeed(false)
          : Schema.decodeUnknownEffect(Schema.Boolean)(value).pipe(Effect.mapError(storageFailed)),
      ),
    );
    const arm = Effect.flatMap(Clock.currentTimeMillis, (now) =>
      fromStorage(() => state.storage.setAlarm(now + 1_000)),
    );
    const send = (socket: WebSocket, value: number) => {
      socket.send(JSON.stringify({ revision: value }));
      socket.serializeAttachment({ revision: value });
    };
    const notify = (value: number) =>
      Effect.try({
        try: () => {
          for (const socket of state.getWebSockets()) {
            const attachment = Schema.decodeUnknownSync(
              Schema.NullOr(Schema.Struct({ revision: Schema.Int })),
            )(socket.deserializeAttachment());
            if (attachment === null || attachment.revision < value) send(socket, value);
          }
        },
        catch: socketFailed,
      });
    const disarm = fromStorage(() => state.storage.deleteAlarm());
    const begin = metadata.withPermits(1)(
      Effect.gen(function* () {
        if (!marked) {
          yield* arm;
          yield* fromStorage(() => state.storage.put("pending", true));
          marked = true;
        }
        writes++;
      }),
    );
    const finish = metadata.withPermits(1)(
      Effect.gen(function* () {
        writes--;
        const next = (yield* revision) + 1;
        const last = writers === 1;
        yield* fromStorage(() =>
          state.storage.put(last ? { revision: next, pending: false } : { revision: next }),
        );
        if (last) marked = false;
        yield* notify(next);
        if (last) yield* disarm;
      }),
    );
    const recover = metadata.withPermits(1)(
      Effect.gen(function* () {
        if (writes > 0) return yield* arm;
        if (yield* pending) {
          const next = (yield* revision) + 1;
          yield* fromStorage(() => state.storage.put({ revision: next, pending: false }));
        }
        marked = false;
        yield* notify(yield* revision);
        yield* disarm;
      }),
    );
    const invoke = (
      invocation: typeof FacetInvocation.Type,
      load: () => Promise<typeof FacetBundle.Type>,
      elicitation: ((input: unknown) => Promise<unknown>) | null,
      workflows: ((input: unknown) => Promise<unknown>) | null,
      waited: (ms: number) => void,
      starts: FacetStarts,
      refusals: Set<string>,
      refusable: boolean,
    ) =>
      Effect.scoped(
        Effect.gen(function* () {
          if (invocation.write)
            yield* Effect.acquireRelease(
              Effect.sync(() => void (writers += 1)),
              () => Effect.sync(() => void (writers -= 1)),
            );
          const arrivedAt = yield* Clock.currentTimeMillis;
          const place = yield* turns
            .whileWaiting(
              invocation.body.length,
              refusable ? refused("full") : undefined,
              admit(invocation.identity, invocation.concurrent).pipe(
                Effect.tap(({ turn }) => turn),
              ),
            )
            .pipe(Effect.withSpan("runtime.app.data.admit"));
          const beforeStart = <A>(step: Effect.Effect<A, SupervisorFailed>) =>
            refusable ? Effect.catch(step, () => refused(reset ? "ending" : "storage")) : step;
          const tooLate = beforeStart(Effect.fail(failed("storage")));
          if (reset) return yield* tooLate;
          if (refusable && (yield* Clock.currentTimeMillis) - arrivedAt > longestWaitMs) {
            place.passUnused();
            return yield* refused("late");
          }
          yield* Effect.acquireRelease(
            Effect.sync(() => {
              inFacet += 1;
            }),
            () =>
              Effect.sync(() => {
                inFacet -= 1;
              }),
          );
          const entrypoint = yield* acquire(invocation, load, starts);
          const observedRevision = yield* beforeStart(revision);
          let cacheChanged = false;
          if (invocation.write)
            yield* Effect.acquireRelease(beforeStart(begin), () =>
              finish.pipe(Effect.catch(() => Effect.void)),
            );
          const run = Effect.gen(function* () {
            const namespace = invocation.cacheNamespace;
            const leases =
              namespace === undefined
                ? undefined
                : yield* holdLeases((command) => store(namespace, command));
            const closeLeases = () =>
              leases === undefined ? Promise.resolve() : Effect.runPromise(leases.close);
            const call = yield* Effect.acquireRelease(
              Effect.suspend(() => {
                if (reset) return Effect.ensuring(tooLate, Effect.promise(closeLeases));
                const id = invocation.id;
                const result = new Promise((resolve) => {
                  resolve(
                    entrypoint.invoke(
                      id,
                      invocation.body,
                      invocation.headers,
                      elicitation,
                      workflows,
                      leases === undefined
                        ? null
                        : (command) =>
                            Effect.runPromise(
                              Schema.decodeUnknownEffect(CacheCommand)(command).pipe(
                                Effect.mapError(() => new CacheError({ reason: "invalid" })),
                                Effect.flatMap(leases.transport),
                                Effect.tapError((error) =>
                                  Effect.sync(() => refusals.add(refusalOf(error))),
                                ),
                                Effect.tap(() =>
                                  Effect.sync(() => {
                                    if (discardsEvaluated(command)) cacheChanged = true;
                                  }),
                                ),
                                Effect.match({
                                  onSuccess: (value) => ({ ok: true as const, value }),
                                  onFailure: (error) => ({ ok: false as const, error }),
                                }),
                                Effect.flatMap(Schema.encodeEffect(CacheReply)),
                                Effect.orDie,
                              ),
                            ),
                    ),
                  );
                  place.pass();
                }).then(Result.succeed, (cause) => Result.fail(facetFailed(cause)));
                return Effect.succeed({ id, result });
              }),
              ({ id, result }, exit) =>
                Effect.promise(async () => {
                  if (Exit.isFailure(exit) && !invocation.concurrent) {
                    state.facets.abort("data", facetStop.cancelled);
                  }
                  if (Exit.isSuccess(exit) && entrypoint.finish !== undefined) {
                    if (finishing++ === 0)
                      finished = new Promise<void>((resolve) => {
                        settle = resolve;
                      });
                    state.waitUntil(
                      entrypoint
                        .finish(id)
                        .catch(() => undefined)
                        .then(closeLeases)
                        .finally(() => {
                          if (--finishing === 0) settle();
                        }),
                    );
                    return;
                  }
                  await Promise.allSettled([
                    Promise.resolve().then(() => entrypoint.cancel(id)),
                    result,
                  ]);
                  await closeLeases();
                }),
            );
            const from = yield* Clock.currentTimeNanos;
            const result = yield* Effect.promise(() => call.result).pipe(
              Effect.withSpan("runtime.app.data.facet"),
            );
            waited(Number((yield* Clock.currentTimeNanos) - from) / 1_000_000);
            if (Result.isFailure(result)) return yield* result.failure;
            return yield* Schema.decodeUnknownEffect(Schema.Json)(result.success).pipe(
              Effect.mapError(() => failed("invalid-result")),
            );
          });
          const value = yield* run;
          return {
            value,
            revision: observedRevision,
            ...(cacheChanged ? { cacheChanged: true } : {}),
          };
        }),
      );
    const erasure = facetErasure(state, loader, () => {
      if (calls.size > 0 || admission.running > 0 || finishing > 0 || writes > 0) return false;
      state.facets.abort("data", "Released by its supervisor");
      active = undefined;
      marked = false;
      return true;
    });
    return {
      enter,
      stored: enter(metadata.withPermits(1)(erasure.stored)),
      erase: enter(metadata.withPermits(1)(erasure.erase)),
      restore: (restorePoint: string) =>
        enter(metadata.withPermits(1)(erasure.restore(restorePoint))),
      cache: (namespace: string, command: unknown) => enter(cache(namespace, command)),
      observedCache: (namespace: string, command: unknown, trace?: string, invocation?: string) =>
        runningIn(trace, invocation).pipe(
          Effect.flatMap(({ supervisor, wokeEarlier, wokeByWake, isolateWoke }) =>
            Effect.gen(function* () {
              const from = yield* Clock.currentTimeNanos;
              const reply = yield* cache(namespace, command);
              const handleMs = Number((yield* Clock.currentTimeNanos) - from) / 1_000_000;
              return {
                reply,
                supervisor: { ...supervisor, handleMs },
                wokeEarlier,
                wokeByWake,
                isolateWoke,
              };
            }),
          ),
        ),
      wake: (trace?: string, invocation?: string) =>
        runningIn(trace, invocation, true).pipe(
          Effect.map(({ supervisor, isolateWoke }) => ({ supervisor, isolateWoke })),
        ),
      evaluated: (command: unknown, trace?: string) =>
        runningIn(trace).pipe(
          Effect.flatMap(({ supervisor }) =>
            evaluated.command(command).pipe(
              Effect.map((reply): EvaluatedEntry | EvaluatedWritten | EvaluatedChanged =>
                typeof reply === "boolean"
                  ? { kept: reply, supervisor }
                  : reply === null
                    ? { missing: true, supervisor }
                    : { ...reply, supervisor },
              ),
              Effect.orElseSucceed((): EvaluatedEntry => ({ missing: true, supervisor })),
            ),
          ),
        ),
      invoke: (
        input: typeof FacetInvocation.Type,
        load: () => Promise<typeof FacetBundle.Type>,
        elicitation: ((input: unknown) => Promise<unknown>) | null = null,
        workflows: ((input: unknown) => Promise<unknown>) | null = null,
        options: { readonly refusable?: boolean } = {},
      ) =>
        Effect.suspend(() => {
          const cold = received === 0;
          return enter(
            Effect.scoped(
              Effect.gen(function* () {
                const invocation = yield* Schema.decodeUnknownEffect(
                  Schema.toType(FacetInvocation),
                )(input).pipe(Effect.mapError(() => failed("invalid-invocation")));
                if (!serves(invocation.app)) {
                  yield* Effect.annotateCurrentSpan("executor.supervisor.refused", "other-app");
                  return yield* failed("other-app");
                }
                const handle = {
                  cancel: yield* Deferred.make<void>(),
                  done: yield* Deferred.make<void>(),
                };
                if (calls.has(invocation.id)) return yield* failed("duplicate");
                yield* Effect.acquireRelease(
                  Effect.sync(() => {
                    calls.set(invocation.id, handle);
                  }),
                  () =>
                    Effect.gen(function* () {
                      calls.delete(invocation.id);
                      yield* Deferred.succeed(handle.done, undefined);
                    }),
                );
                const started = yield* Clock.currentTimeNanos;
                let waitMs = 0;
                const starts: FacetStarts = { facet: false, worker: false, recycled: false };
                const refusals = new Set<string>();
                const annotate = () =>
                  Effect.annotateCurrentSpan({
                    "executor.supervisor.cold": cold,
                    "executor.supervisor.isolate_cold": cold && firstInIsolate,
                    "executor.supervisor.isolate": isolateName(),
                    ...(setup.setupMs === undefined
                      ? {}
                      : { "executor.supervisor.setup_ms": setup.setupMs }),
                    "executor.facet.cold": starts.facet,
                    "executor.facet.worker_cold": starts.worker,
                    "executor.facet.recycled": starts.recycled,
                    "executor.data.write": invocation.write,
                    ...(refusals.size === 0
                      ? {}
                      : { "executor.cache.refused": [...refusals].sort().join(",") }),
                  });
                const result = yield* Effect.raceFirst(
                  invoke(
                    invocation,
                    load,
                    elicitation,
                    workflows,
                    (ms) => {
                      waitMs += ms;
                    },
                    starts,
                    refusals,
                    options.refusable === true,
                  ),
                  Deferred.await(handle.cancel).pipe(Effect.andThen(Effect.interrupt)),
                ).pipe(Effect.ensuring(Effect.suspend(annotate)));
                const elapsedMs = Number((yield* Clock.currentTimeNanos) - started) / 1_000_000;
                const isolateCold = cold && firstInIsolate;
                const startedParts = [
                  ...(cold ? ["supervisor" as const] : []),
                  ...(isolateCold ? ["supervisor-isolate" as const] : []),
                  ...(starts.facet ? ["facet" as const] : []),
                  ...(starts.worker ? ["facet-worker" as const] : []),
                ];
                return {
                  ...result,
                  timing: {
                    elapsedMs,
                    waitMs,
                    started: startedParts,
                  },
                };
              }),
            ),
          );
        }),
      cancel: (id: string) =>
        enter(
          Effect.gen(function* () {
            const handle = calls.get(id);
            if (handle === undefined) return;
            yield* Deferred.succeed(handle.cancel, undefined);
            yield* Deferred.await(handle.done);
          }),
        ),
      initial: (socket: WebSocket) =>
        enter(
          metadata.withPermits(1)(
            Effect.flatMap(revision, (current) =>
              Effect.try({ try: () => send(socket, current), catch: socketFailed }),
            ),
          ),
        ),
      subscribe: (socket: WebSocket) =>
        enter(
          metadata.withPermits(1)(
            Effect.gen(function* () {
              const current = yield* revision;
              yield* Effect.try({
                try: () => {
                  state.acceptWebSocket(socket);
                  send(socket, current);
                },
                catch: socketFailed,
              });
            }),
          ),
        ),
      recover: enter(recover),
      unload: (identity: string) =>
        enter(
          Effect.gen(function* () {
            if (!unloadReplacedFacets) return false;
            while (finishing > 0) {
              const current = finished;
              yield* Effect.promise(() => current);
            }
            if (admission.running > 0) return false;
            const supervisor = state.id.toString();
            const name = `${supervisor}:${identity}`;
            const loaded = workerName(name);
            const recorded = loadedFacets.get(supervisor)?.loaded === loaded;
            if (active !== loaded && !recorded) return false;
            if (active === loaded) {
              state.facets.abort("data", facetStop.unloaded);
              active = undefined;
            }
            if (recorded) loadedFacets.delete(supervisor);
            yield* unloadReplaced({ name, loaded });
            return true;
          }),
        ),
    };
  });

interface SelectedAccount {
  readonly id: string;
}
export const facetIdentity = (
  build: string,
  accounts: Readonly<Record<string, SelectedAccount | ReadonlyArray<SelectedAccount>>>,
) =>
  fingerprint(
    crypto,
    JSON.stringify([
      build,
      Object.entries(accounts)
        .sort(([left], [right]) => (left < right ? -1 : 1))
        .map(([slot, selected]) => [
          slot,
          "id" in selected ? selected.id : selected.map((account) => account.id),
        ]),
    ]),
  );
