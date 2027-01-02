import { Cause, Clock, Deferred, Effect, Exit, Fiber, Option, Result, Schema } from "effect";
import type { HostCrypto } from "./host-crypto.ts";
import { Digest } from "effect/crypto";
import { Hex } from "effect/encoding";
import {
  changeCheckMillis,
  declarationFreshness,
  declarationLimits,
  durableHeadStartMillis,
  durablePatienceMillis,
  type BackgroundWork,
  type DeclarationCache,
  type DeclarationLimits,
  type DurableDeclarations,
  type DurableWrite,
  type KeptEntry,
  type PendingLoad,
  type SharedLoad,
} from "../contracts/declarations.ts";
import type { HostApi, ResourceLifecycle } from "../contracts/executor.ts";
import type { AppRequirements } from "../contracts/apps.ts";
import { appCacheNamespace, type HostApiCheck } from "../contracts/host-api.ts";
import { type AccountId, type OwnerId, StorageError } from "../contracts/shared.ts";
import type { makeOAuth } from "./oauth.ts";
import { makeHandoff } from "./handoff.ts";
import { makeListingRoom } from "./listing-room.ts";
import { joinWork } from "./shared-work.ts";
import { resolveWithDegraded, type InvocationSnapshot } from "./tools.ts";
import { accountAuthority } from "./selection.ts";

interface LargeEntry {
  readonly app: string;
  readonly at: number;
  readonly bytes: number;
  readonly readAt: number;
  readonly value: WeakRef<object>;
}

const largeEntries = 32;
const sharedLoadMillis = 30_000;
const checkBeforeRunHoldsMillis = 1_000;

class Decoded {
  readonly value: unknown;
  constructor(value: unknown) {
    this.value = value;
  }
}

export const makeDeclarationCache = (
  limits: DeclarationLimits = declarationLimits,
): DeclarationCache => {
  const entries = new Map<string, KeptEntry>();
  const large = new Map<string, LargeEntry>();
  const loads = new Map<string, PendingLoad>();
  const changes = new Map<string, number>();
  const checks = new Map<string, number>();
  let bytes = 0;
  let renewals = 0;
  const size = (entry: KeptEntry) => (entry.kind === "json" ? entry.json.length * 2 : entry.bytes);
  const remove = (key: string) => {
    large.delete(key);
    const entry = entries.get(key);
    if (entry === undefined) return;
    entries.delete(key);
    bytes -= size(entry);
  };
  return {
    get: (key) =>
      Effect.map(Clock.currentTimeMillis, (now): KeptEntry | undefined => {
        const entry = entries.get(key);
        if (entry === undefined) {
          const found = large.get(key);
          const value = found?.value.deref();
          return found === undefined ||
            value === undefined ||
            now - found.readAt >= changeCheckMillis
            ? undefined
            : { kind: "value", app: found.app, at: found.at, bytes: found.bytes, value };
        }
        entries.delete(key);
        entries.set(key, entry);
        return entry;
      }),
    shared: (key, at) => {
      const found = large.get(key);
      return found?.at === at ? found.value.deref() : undefined;
    },
    set: (key, entry) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        const known = large.get(key);
        if (known !== undefined && known.at > entry.at && known.value.deref() !== undefined) return;
        const kept = entries.get(key);
        if (kept !== undefined && kept.at > entry.at && size(entry) > limits.entryBytes) return;
        remove(key);
        if (entry.at <= (changes.get(entry.app) ?? -Infinity)) return;
        if (size(entry) > limits.entryBytes) {
          for (const [other, { value }] of large)
            if (value.deref() === undefined) large.delete(other);
          if (entry.kind === "value" && typeof entry.value === "object" && entry.value !== null)
            large.set(key, { ...entry, readAt: now, value: new WeakRef(entry.value) });
          for (const oldest of large.keys()) {
            if (large.size <= largeEntries) break;
            large.delete(oldest);
          }
          return;
        }
        entries.set(key, entry);
        bytes += size(entry);
        for (const oldest of entries.keys()) {
          if (entries.size <= limits.entries && bytes <= limits.bytes) break;
          remove(oldest);
        }
      }),
    forget: remove,
    retains: (json) => json.length * 2 <= limits.entryBytes,
    recalls: new Map(),
    sharedLoads: new Map(),
    indexing: new Map(),
    indexed: new Map(),
    pending: (key) => loads.get(key),
    begin: (key, load) => {
      loads.set(key, load);
    },
    end: (key, load) => {
      if (loads.get(key) === load) loads.delete(key);
    },
    changed: (app, at) => {
      if (at <= (changes.get(app) ?? -Infinity)) return;
      changes.set(app, at);
      for (const kept of [entries, large])
        for (const [key, entry] of kept) if (entry.app === app && entry.at <= at) remove(key);
    },
    outdated: (app, at) => at <= (changes.get(app) ?? -Infinity),
    checked: (app) => checks.get(app),
    check: (app, started) => {
      checks.set(app, started);
    },
    usage: () => ({ entries: entries.size, bytes }),
    renewing: () => {
      if (renewals >= limits.renewals) return false;
      renewals += 1;
      return true;
    },
    renewed: () => {
      renewals = Math.max(0, renewals - 1);
    },
    room: makeListingRoom(),
  };
};

export const versionHostApi = (
  hostApi: HostApi | undefined,
  version: { readonly requirements: AppRequirements },
): HostApiCheck | undefined =>
  hostApi !== undefined && hostApi.reads(version.requirements)
    ? { revision: hostApi.revision, documents: hostApi.documents }
    : undefined;

const JsonText = Schema.fromJsonString(Schema.Unknown);

export const makeDeclarations = (options: {
  readonly cache: DeclarationCache;
  readonly durable: DurableDeclarations | undefined;
  readonly background: BackgroundWork | undefined;
  readonly resolveAccount: ReturnType<typeof makeOAuth>["resolveSelected"];
  readonly resolveAccountEach?: ReturnType<typeof makeOAuth>["resolveSelectedEach"];
  readonly accountsUsable: ReturnType<typeof makeOAuth>["usableAll"];
  readonly accountsUsableEach: ReturnType<typeof makeOAuth>["usableEach"];
  readonly accountsUsableSelected?: ReturnType<typeof makeOAuth>["usableSelected"];
  readonly accountsUsableSelectedEach?: ReturnType<typeof makeOAuth>["usableSelectedEach"];
  readonly crypto: HostCrypto;
  readonly lifecycle: ResourceLifecycle | undefined;
  readonly hostApi: HostApi | undefined;
}) => {
  const digest = (bytes: Uint8Array) =>
    options.crypto.digest.digest(Digest.sha256, bytes).pipe(Effect.map(Hex.encode));
  const key = (command: string, state: InvocationSnapshot) =>
    Effect.gen(function* () {
      const selections = state.selections.map(({ slot, accounts }) => [
        slot,
        accounts.map((account) => [
          account.id,
          account.provider,
          account.method,
          account.credentialGeneration,
        ]),
      ]);
      return yield* digest(
        new TextEncoder().encode(
          JSON.stringify([
            command,
            state.app.owner,
            state.app.id,
            state.version.id,
            appCacheNamespace(state.version.build, versionHostApi(options.hostApi, state.version)),
            state.scope,
            selections,
          ]),
        ),
      );
    });
  const checksOf = (state: Pick<InvocationSnapshot, "selections">) => {
    const selected = state.selections.flatMap(({ required, accounts }) =>
      accounts.map((account) => ({ account, provider: required.definition })),
    );
    const { user: linked, app: appUses } = accountAuthority(state.selections);
    return {
      selected,
      linked,
      appUses,
      permitted: (allowed: ReadonlySet<AccountId>) =>
        selected.every(({ account }) => allowed.has(account.id)),
    };
  };
  const authorize = (state: InvocationSnapshot) =>
    Effect.gen(function* () {
      const lifecycle = options.lifecycle;
      const checks = checksOf(state);
      const [, usability] = yield* Effect.all(
        [
          lifecycle === undefined
            ? Effect.void
            : lifecycle.appResolving(state.app, checks.linked, checks.appUses).pipe(
                Effect.catchTag("AppUseRefused", () => Effect.fail(new StorageError())),
                Effect.flatMap((allowed) =>
                  checks.permitted(allowed) ? Effect.void : Effect.fail(new StorageError()),
                ),
              ),
          options.accountsUsableSelected !== undefined
            ? options.accountsUsableSelected(state.selections)
            : Effect.as(options.accountsUsable(checks.selected), "ready" as const),
        ],
        { concurrency: "unbounded" },
      );
      return usability;
    });
  const authorizeAll = (
    owner: OwnerId,
    states: ReadonlyArray<Pick<InvocationSnapshot, "app" | "selections">>,
  ) =>
    Effect.gen(function* () {
      const lifecycle = options.lifecycle;
      const checks = states.map(checksOf);
      const [rechecked, usable] = yield* Effect.all(
        [
          lifecycle === undefined || states.length === 0
            ? Effect.succeed(undefined)
            : lifecycle.appsResolving(
                owner,
                states.map((state, index) => ({
                  id: state.app.id,
                  accounts: checks[index]?.linked ?? [],
                  appUses: checks[index]?.appUses ?? [],
                })),
              ),
          options.accountsUsableSelectedEach !== undefined
            ? options.accountsUsableSelectedEach(states.map((state) => state.selections))
            : Effect.map(
                options.accountsUsableEach(checks.map(({ selected }) => selected)),
                (results) =>
                  results.map((result) =>
                    Result.isSuccess(result)
                      ? Result.succeed("ready" as const)
                      : Result.fail(result.failure),
                  ),
              ),
        ],
        { concurrency: "unbounded" },
      );
      return checks.map(
        (
          check,
          index,
        ): Result.Result<"ready" | "partial", Effect.Error<ReturnType<typeof authorize>>> => {
          const recheck = rechecked?.[index];
          if (recheck !== undefined) {
            if (Result.isFailure(recheck)) return Result.fail(recheck.failure);
            if (!check.permitted(recheck.success)) return Result.fail(new StorageError());
          }
          return usable[index] ?? Result.fail(new StorageError());
        },
      );
    });
  const entryOf = (app: string, at: number, json: string, value: unknown): KeptEntry =>
    value === undefined || options.cache.retains(json)
      ? { kind: "json", app, at, json }
      : { kind: "value", app, at, value: new Decoded(value), bytes: json.length * 2 };
  const recall = (app: string, id: string) =>
    options.durable === undefined ? Effect.succeed(undefined) : options.durable.get(app, id);
  const persist = <E>(
    app: string,
    id: string,
    entry: Effect.Effect<DurableWrite, E>,
  ): Effect.Effect<void> => {
    const durable = options.durable;
    if (durable === undefined) return Effect.void;
    return entry.pipe(
      Effect.flatMap((kept) => durable.set(app, id, kept)),
      Effect.catchCause(() => Effect.logWarning("Durable declaration write failed")),
    );
  };
  const persistAfterReply = <E>(
    app: string,
    id: string,
    entry: Effect.Effect<DurableWrite, E>,
  ): Effect.Effect<void> => {
    const write = persist(app, id, entry);
    return options.durable === undefined || options.background === undefined
      ? write
      : options.background(write).pipe(Effect.asVoid);
  };
  const followChanges = (app: string): Effect.Effect<void> =>
    Effect.gen(function* () {
      const durable = options.durable;
      if (durable === undefined) return;
      const now = yield* Clock.currentTimeMillis;
      const last = options.cache.checked(app);
      if (last !== undefined && now - last < changeCheckMillis) return;
      options.cache.check(app, now);
      const read = durable.changed(app).pipe(
        Effect.tap((at) =>
          Effect.sync(() => {
            if (at !== undefined) options.cache.changed(app, at);
          }),
        ),
        Effect.asVoid,
      );
      const accepted = options.background === undefined ? false : yield* options.background(read);
      if (!accepted) yield* read;
    });
  return {
    key,
    followChanges,
    hostApi: (version: Parameters<typeof versionHostApi>[1]) =>
      versionHostApi(options.hostApi, version),
    authorize,
    authorizeAll,
    recall,
    persist,
    read: <E>(
      command: string,
      state: InvocationSnapshot,
      evaluate: (
        context: Effect.Success<ReturnType<typeof resolveWithDegraded>>["context"],
      ) => Effect.Effect<unknown, E>,
      policy: {
        readonly retain?: (value: unknown) => boolean;
        readonly current?: (value: unknown) => Effect.Effect<boolean>;
        readonly revalidate?: (value: unknown) => boolean;
        readonly live?: boolean;
        readonly refreshStale?: boolean;
        readonly shareDecoded?: boolean;
        readonly shareLoads?: boolean;
        readonly beforeRun?: Effect.Effect<void, Effect.Error<ReturnType<typeof authorize>>>;
      } = {},
    ) =>
      Effect.gen(function* () {
        const started = yield* Clock.currentTimeMillis;
        const { beforeRun } = policy;
        const resolved = resolveWithDegraded(
          state,
          options.resolveAccount,
          options.resolveAccountEach,
        );
        const checked =
          beforeRun === undefined
            ? resolved
            : Effect.gen(function* () {
                const asked = yield* Clock.currentTimeMillis;
                const sentAfterCheck = Effect.andThen(Effect.yieldNow, Effect.exit(resolved));
                const [, outcome] = yield* Effect.all([beforeRun, sentAfterCheck], {
                  concurrency: "unbounded",
                });
                const waited = (yield* Clock.currentTimeMillis) - asked;
                if (Exit.isFailure(outcome) || waited > checkBeforeRunHoldsMillis) yield* beforeRun;
                return yield* outcome;
              });
        const authorized =
          beforeRun === undefined ? authorize(state) : Effect.succeed("ready" as const);
        const evaluated = Effect.flatMap(checked, ({ context, degraded }) =>
          Effect.map(evaluate(context), (value) => ({ value, degraded })),
        );
        if (policy.live === true) {
          yield* Effect.annotateCurrentSpan("executor.declarations.cache", "live");
          return (yield* evaluated).value;
        }
        const id = yield* key(command, state);
        const evaluation = Effect.gen(function* () {
          const { value, degraded } = yield* evaluated;
          if (degraded.length > 0 || (policy.retain !== undefined && !policy.retain(value)))
            return { value, kept: undefined };
          const json = yield* Schema.encodeEffect(JsonText)(value).pipe(
            Effect.mapError(() => new StorageError()),
          );
          yield* options.cache.set(
            id,
            entryOf(state.app.id, started, json, policy.shareDecoded === true ? value : undefined),
          );
          const kept = { at: started, json, until: started + declarationFreshness.maxStaleMillis };
          return { value, kept };
        });
        const load = evaluation.pipe(
          Effect.tap(({ kept }) =>
            kept === undefined
              ? Effect.void
              : persistAfterReply(state.app.id, id, Effect.succeed(kept)),
          ),
          Effect.map(({ value }) => value),
        );
        const joined: typeof load = Effect.flatMap(Clock.currentTimeMillis, (now) => {
          const loads = options.cache.sharedLoads;
          const running = loads.get(id);
          if (running !== undefined)
            return Effect.gen(function* () {
              const left = running.started + sharedLoadMillis - now;
              const done = yield* Effect.timeoutOption(running.done.await, Math.max(left, 0));
              if (Option.isNone(done) || done.value === undefined) {
                if (loads.get(id) === running) loads.delete(id);
                return yield* joined;
              }
              if (done.value === "failed") return yield* load;
              const { value } = done.value;
              if (options.cache.outdated(state.app.id, running.started)) return yield* joined;
              if (policy.current !== undefined && !(yield* policy.current(value)))
                return yield* load;
              yield* resolved;
              yield* Effect.annotateCurrentSpan("executor.declarations.shared", true);
              return value;
            });
          const mine: SharedLoad = { started: now, done: makeHandoff() };
          loads.set(id, mine);
          return load.pipe(
            Effect.onExit((exit) =>
              Effect.suspend(() => {
                if (loads.get(id) === mine) loads.delete(id);
                return mine.done.settle(
                  Exit.isSuccess(exit)
                    ? { value: exit.value }
                    : Cause.hasInterruptsOnly(exit.cause)
                      ? undefined
                      : "failed",
                );
              }),
            ),
          );
        });
        const loaded = policy.shareLoads === true ? joined : load;
        const refreshed = evaluation.pipe(
          Effect.flatMap(({ kept }) =>
            kept === undefined ? Effect.void : persist(state.app.id, id, Effect.succeed(kept)),
          ),
        );
        const fresh = (entry: KeptEntry | undefined, now: number) =>
          (entry?.kind === "json" || entry?.value instanceof Decoded) &&
          now - entry.at < declarationFreshness.maxStaleMillis
            ? entry
            : undefined;
        const miss = Effect.annotateCurrentSpan("executor.declarations.cache", "miss").pipe(
          Effect.andThen(loaded),
        );
        const serve = (cached: KeptEntry) =>
          Effect.gen(function* () {
            const age = (yield* Clock.currentTimeMillis) - cached.at;
            if (age >= declarationFreshness.maxStaleMillis) return yield* miss;
            const decoded =
              cached.kind === "json"
                ? yield* Schema.decodeEffect(JsonText)(cached.json).pipe(Effect.option)
                : cached.value instanceof Decoded
                  ? Option.some(cached.value.value)
                  : Option.none();
            if (Option.isNone(decoded)) {
              yield* Effect.annotateCurrentSpan("executor.declarations.cache", "miss");
              return yield* load;
            }
            const value = decoded.value;
            if (policy.current !== undefined && !(yield* policy.current(value))) {
              yield* Effect.annotateCurrentSpan("executor.declarations.cache", "outdated");
              return yield* load;
            }
            const stale = age >= declarationFreshness.freshMillis;
            const background = options.background;
            if (stale && policy.refreshStale === false) {
              if ((yield* authorized) === "partial") return yield* loaded;
              yield* Effect.annotateCurrentSpan({
                "executor.declarations.cache": "stale",
                "executor.declarations.age_ms": age,
              });
              return value;
            }
            if (stale && background === undefined) {
              yield* Effect.annotateCurrentSpan("executor.declarations.cache", "expired");
              return yield* loaded;
            }
            if (stale && policy.revalidate?.(value) === true) {
              yield* Effect.annotateCurrentSpan({
                "executor.declarations.cache": "revalidated",
                "executor.declarations.age_ms": age,
              });
              return yield* loaded;
            }
            if ((yield* authorized) === "partial") return yield* loaded;
            yield* Effect.annotateCurrentSpan({
              "executor.declarations.cache": stale ? "stale" : "hit",
              "executor.declarations.age_ms": age,
            });
            if (stale && background !== undefined)
              yield* Effect.uninterruptible(
                Effect.gen(function* () {
                  if (options.cache.pending(id) !== undefined) return;
                  const refresh: PendingLoad = {
                    started: yield* Clock.currentTimeMillis,
                    waiters: 0,
                    overdue: false,
                    unwatched: makeHandoff(),
                    done: makeHandoff(),
                  };
                  options.cache.begin(id, refresh);
                  const accepted = yield* background(
                    refreshed.pipe(
                      Effect.timeout(declarationFreshness.refreshMillis),
                      Effect.catchCause(() => Effect.logWarning("Declaration refresh failed")),
                      Effect.asVoid,
                      Effect.onExit(() =>
                        Effect.suspend(() => {
                          options.cache.end(id, refresh);
                          return refresh.done.settle(undefined);
                        }),
                      ),
                      Effect.withSpan("sdk.declarations.refresh"),
                    ),
                  );
                  if (!accepted) options.cache.end(id, refresh);
                }),
              );
            return value;
          });
        const beside = Effect.uninterruptible(
          Effect.gen(function* () {
            const background = options.background;
            if (background === undefined) return miss;
            if (options.cache.pending(id) !== undefined)
              return Fiber.join(recalling).pipe(
                Effect.timeoutOption(durablePatienceMillis),
                Effect.flatMap((found) => recalled(Option.getOrUndefined(found)) ?? miss),
              );
            const result = yield* Deferred.make<
              Effect.Success<typeof evaluation>,
              Effect.Error<typeof evaluation>
            >();
            const load: PendingLoad = {
              started: yield* Clock.currentTimeMillis,
              waiters: 0,
              overdue: false,
              unwatched: makeHandoff(),
              done: makeHandoff(),
            };
            options.cache.begin(id, load);
            const accepted = yield* background(
              evaluation.pipe(
                Effect.exit,
                Effect.tap((exit) => Deferred.done(result, exit)),
                Effect.flatMap((exit) =>
                  Exit.isSuccess(exit) && exit.value.kept !== undefined
                    ? persist(state.app.id, id, Effect.succeed(exit.value.kept))
                    : Effect.void,
                ),
                Effect.raceFirst(
                  Effect.sleep(declarationFreshness.refreshMillis).pipe(
                    Effect.andThen(load.unwatched.await),
                    Effect.andThen(Effect.logWarning("Declaration evaluation stopped")),
                  ),
                ),
                Effect.onExit(() =>
                  Effect.suspend(() => {
                    options.cache.end(id, load);
                    return load.done.settle(undefined);
                  }),
                ),
                Effect.ensuring(Deferred.interrupt(result)),
                Effect.asVoid,
                Effect.withSpan("sdk.declarations.evaluate"),
                Effect.interruptible,
              ),
            );
            if (!accepted) {
              options.cache.end(id, load);
              return miss;
            }
            return Effect.annotateCurrentSpan("executor.declarations.cache", "miss").pipe(
              Effect.andThen(Deferred.await(result)),
              Effect.ensuring(load.unwatched.settle(undefined)),
              Effect.map(({ value }) => value),
            );
          }),
        );
        yield* followChanges(state.app.id);
        const kept = fresh(yield* options.cache.get(id), yield* Clock.currentTimeMillis);
        if (kept !== undefined) return yield* serve(kept);
        if (options.durable === undefined) return yield* miss;
        const recalling = yield* Effect.forkChild(
          joinWork(
            options.cache.recalls,
            id,
            recall(state.app.id, id).pipe(
              Effect.flatMap((found) =>
                Effect.gen(function* () {
                  if (found === undefined || options.cache.outdated(state.app.id, found.at))
                    return undefined;
                  const decoded =
                    policy.shareDecoded !== true || options.cache.retains(found.json)
                      ? Option.none()
                      : yield* Schema.decodeEffect(JsonText)(found.json).pipe(Effect.option);
                  const entry = entryOf(
                    state.app.id,
                    found.at,
                    found.json,
                    Option.getOrUndefined(decoded),
                  );
                  yield* options.cache.set(id, entry);
                  return entry;
                }),
              ),
            ),
          ).pipe(
            Effect.flatMap((entry) =>
              Effect.map(Clock.currentTimeMillis, (now) =>
                entry === undefined || options.cache.outdated(state.app.id, entry.at)
                  ? undefined
                  : fresh(entry, now),
              ),
            ),
          ),
        );
        const recalled = (found: KeptEntry | undefined) =>
          found !== undefined
            ? Effect.annotateCurrentSpan("executor.declarations.source", "durable").pipe(
                Effect.andThen(serve(found)),
              )
            : undefined;
        const early = yield* Fiber.join(recalling).pipe(
          policy.refreshStale === false
            ? Effect.map(Option.some)
            : Effect.timeoutOption(durableHeadStartMillis),
        );
        if (Option.isSome(early)) return yield* recalled(early.value) ?? miss;
        return yield* Effect.raceFirst(
          yield* beside,
          Fiber.join(recalling).pipe(Effect.flatMap((found) => recalled(found) ?? Effect.never)),
        );
      }).pipe(
        Effect.withSpan("sdk.declarations.read", {
          attributes: { "executor.declarations.command": command },
        }),
      ),
  };
};
export type Declarations = ReturnType<typeof makeDeclarations>;
