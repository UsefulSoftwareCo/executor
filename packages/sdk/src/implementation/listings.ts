import {
  Cause,
  Clock,
  Effect,
  Exit,
  Fiber,
  Option,
  Result,
  Schema,
  Scope,
  Semaphore,
  Tracer,
} from "effect";
import {
  defaultToolListingPolicy,
  durableHeadStartMillis,
  listingRoomCallWaitMillis,
  listingRetry,
  type BackgroundWork,
  type DeclarationCache,
  type LoadRoom,
  type PendingLoad,
  type RoomHold,
  type ToolListingPolicy,
} from "../contracts/declarations.ts";
import {
  refusedHostApi,
  type Tool,
  ToolListingBusy,
  ToolListingTimedOut,
  ToolSearchListing,
  ToolSearchUnavailable,
  type AppEvaluationFailed,
  type AppProviderFailed,
  type ToolListOptions,
  type ToolRouter,
} from "../contracts/tools.ts";
import type { AppAccounts } from "../contracts/apps.ts";
import { OAuthReconnectRequired } from "../contracts/oauth.ts";
import type { OwnerId, VersionId } from "../contracts/shared.ts";
import type { Declarations } from "./declarations.ts";
import { makeHandoff } from "./handoff.ts";
import { joinLiveWork } from "./live-work.ts";
import { decodeListing, type OwnListing, shareListing, shareOwnListing } from "./listing-json.ts";
import {
  type Admit,
  ListingAdmission,
  makeLoadRoom,
  makeRoomHold,
  savedListingBytes,
  withListingUse,
} from "./listing-room.ts";
import type { makeOAuth } from "./oauth.ts";
import {
  reconnectReported,
  resolveWithDegraded,
  type InvocationSnapshot,
  type ResolvedInvocation,
} from "./tools.ts";
import type { ToolSearch } from "./tool-search.ts";

export interface ToolListing {
  readonly catalog: {
    readonly version: VersionId;
    readonly accounts: AppAccounts;
  };
  readonly items: ReadonlyArray<Tool>;
  readonly routers: ReadonlyArray<ToolRouter>;
  readonly itemChars?: ReadonlyArray<number>;
}

export type ListingFailure = AppEvaluationFailed | AppProviderFailed | ToolListingTimedOut;
type ResolveError = Effect.Error<ReturnType<typeof resolveWithDegraded>>;

interface Served {
  readonly listing: ToolListing;
  readonly at: number;
}

type Evaluate = (
  resolved: ResolvedInvocation,
) => Effect.Effect<OwnListing, AppEvaluationFailed | AppProviderFailed | ResolveError>;

export interface SearchableAhead {
  readonly running: PendingLoad | undefined;
  readonly kept: Effect.Success<ReturnType<ToolSearch["listing"]>> | undefined;
  readonly access: Result.Result<
    "ready" | "partial",
    Effect.Error<ReturnType<Declarations["authorize"]>>
  >;
}

interface ListingRead extends ToolListOptions {
  readonly resolved?: ResolvedInvocation;
  readonly authorized?: boolean;
  readonly retain?: boolean;
  readonly hosted?: boolean;
  readonly followChanges?: boolean;
  readonly newerThan?: number;
  readonly roomWaitMillis?: number;
}

class Listed {
  readonly listing: ToolListing;
  room: LoadRoom | undefined;
  constructor(listing: ToolListing, room?: LoadRoom) {
    this.listing = listing;
    this.room = room;
  }
}
class Evaluated {
  readonly listed: Listed;
  readonly bytes: number;
  readonly sizes: ReturnType<typeof shareListing>["sizes"];
  readonly json: ReturnType<typeof shareListing>["json"];
  constructor(shared: ReturnType<typeof shareListing>, room?: LoadRoom) {
    this.listed = new Listed({ ...shared.listing, itemChars: shared.itemChars }, room);
    this.bytes = shared.bytes;
    this.sizes = shared.sizes;
    this.json = shared.json;
  }
}
class Failed {
  readonly error: ListingFailure;
  readonly at: number;
  readonly quickInARow: number;
  readonly retryAt: number;
  constructor(error: ListingFailure, at: number, quickInARow = 0) {
    this.error = error;
    this.at = at;
    this.quickInARow = quickInARow;
    this.retryAt =
      quickInARow === 0
        ? at
        : at + Math.min(listingRetry.firstMillis * 2 ** (quickInARow - 1), listingRetry.mostMillis);
  }
}
class Renewal {
  readonly failure: AppEvaluationFailed | AppProviderFailed | undefined;
  constructor(failure?: AppEvaluationFailed | AppProviderFailed) {
    this.failure = failure;
  }
}
class Unkept {
  readonly error: ResolveError | ToolListingBusy;
  constructor(error: ResolveError | ToolListingBusy) {
    this.error = error;
  }
}
class Stopped {
  readonly elapsedMs: number;
  constructor(elapsedMs: number) {
    this.elapsedMs = elapsedMs;
  }
}
type Outcome = Evaluated | Failed | Unkept | Stopped;

const partial = (routers: ReadonlyArray<ToolRouter>) =>
  routers.some((router) => router.path === "" && router.error !== undefined);

const passing = (error: ListingFailure, quick: boolean) => {
  switch (error._tag) {
    case "ToolListingTimedOut":
      return false;
    case "AppProviderFailed":
      return quick && ["forbidden", "rejected", "rate_limited"].includes(error.reason);
    case "AppEvaluationFailed": {
      const { mcp, skills, failure } = error;
      const status = mcp?.status ?? skills?.status ?? failure?.fields?.["status"];
      return (
        refusedHostApi(failure) ||
        (quick &&
          (status === 403 ||
            status === 429 ||
            skills?.reason === "rate_limited" ||
            failure?.source === "storage"))
      );
    }
  }
};

const withParentSpanByIds = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  Effect.flatMap(Effect.option(Effect.currentParentSpan), (parent) =>
    Option.isNone(parent)
      ? work
      : Effect.withParentSpan(
          work,
          Tracer.externalSpan({
            spanId: parent.value.spanId,
            traceId: parent.value.traceId,
            sampled: parent.value.sampled,
          }),
        ),
  );

const indexedMillis = 30_000;

export const makeListings = (options: {
  readonly cache: DeclarationCache;
  readonly background: BackgroundWork | undefined;
  readonly declarations: Declarations;
  readonly resolveAccount: ReturnType<typeof makeOAuth>["resolveSelected"];
  readonly resolveAccountEach?: ReturnType<typeof makeOAuth>["resolveSelectedEach"];
  readonly policy?: ToolListingPolicy;
  readonly search: ToolSearch;
}) => {
  const policy = options.policy ?? defaultToolListingPolicy;
  const { cache, background, search } = options;
  const searchFillLimit = 2;
  const searchFillGate = Semaphore.makeUnsafe(searchFillLimit);
  const renewalRetryMillis = Math.min(10 * 60_000, policy.renewMillis);
  const room = policy.room;
  const useRoom = room?.counts === "preparing" ? undefined : room;
  const held = (scope: Scope.Scope) => {
    const hold = makeRoomHold();
    return Effect.as(Scope.addFinalizer(scope, hold.release), hold);
  };
  const admission = (use: {
    readonly hold: RoomHold;
    readonly waitMillis: number;
    readonly yields?: () => boolean;
    readonly wanted?: (at: number) => boolean;
    readonly seen?: Effect.Effect<void>;
    readonly before?: Effect.Effect<void>;
    readonly after?: (waitedMs: number) => Effect.Effect<void>;
    readonly refused: (waitedMs: number) => Effect.Effect<"admitted" | "unwanted">;
  }): Admit | undefined =>
    room === undefined
      ? undefined
      : ({ bytes, at, wait }) =>
          Effect.gen(function* () {
            if (at !== undefined && use.wanted?.(at) === false) return "unwanted";
            yield* use.seen ?? Effect.void;
            if (bytes <= room.freeBytes) return "admitted";
            yield* use.before ?? Effect.void;
            const from = yield* Clock.currentTimeMillis;
            const came = yield* cache.room
              .take({
                policy: room,
                bytes,
                waitMillis: wait === false ? 0 : use.waitMillis,
                yields: use.yields ?? (() => false),
                hold: use.hold,
              })
              .pipe(
                Effect.withSpan("sdk.tools.listing.room", {
                  attributes: { "executor.listing.room_bytes": bytes },
                }),
              );
            const waitedMs = (yield* Clock.currentTimeMillis) - from;
            yield* use.after?.(waitedMs) ?? Effect.void;
            if (came) return "admitted";
            return wait === false ? "later" : yield* use.refused(waitedMs);
          });
  const useAdmission = (use: Parameters<typeof admission>[0]) =>
    useRoom === undefined ? undefined : admission(use);
  const renewalKey = (id: string) => `${id}:renewal`;
  const indexOnce = (
    state: InvocationSnapshot,
    id: ToolSearchListing,
    listing: ToolListing,
    at: number,
  ) => {
    const key = `${id}\0${at}`;
    return joinLiveWork(
      cache.indexing,
      key,
      search.write(state, id, listing, at).pipe(
        Effect.andThen(Clock.currentTimeMillis),
        Effect.map((now) => {
          for (const [written, when] of cache.indexed)
            if (now - when >= indexedMillis) cache.indexed.delete(written);
          cache.indexed.set(key, now);
        }),
      ),
    );
  };
  const index = (state: InvocationSnapshot, id: string, listing: ToolListing, at: number) =>
    Effect.gen(function* () {
      const written = cache.indexed.get(`${id}\0${at}`);
      if (written !== undefined && (yield* Clock.currentTimeMillis) - written < indexedMillis)
        return;
      yield* indexOnce(state, ToolSearchListing.make(id), listing, at);
    }).pipe(Effect.catchCause(() => Effect.logWarning("Tool search rows were not saved")));
  const recalledListing = (
    state: InvocationSnapshot,
    id: string,
    recalled: { readonly at: number; readonly json: string },
  ) =>
    Effect.gen(function* () {
      const known = cache.shared(id, recalled.at);
      const decoded =
        known instanceof Listed
          ? Option.some(known.listing)
          : yield* decodeListing(recalled.json).pipe(Effect.option);
      if (Option.isNone(decoded)) return undefined;
      const listed = known instanceof Listed ? known : new Listed(decoded.value);
      yield* cache.set(id, {
        kind: "value",
        app: state.app.id,
        at: recalled.at,
        value: listed,
        bytes: recalled.json.length * 2,
      });
      return listed;
    });
  const renewal = (
    id: string,
    state: InvocationSnapshot,
    started: number,
    failure?: AppEvaluationFailed | AppProviderFailed,
  ) =>
    cache.set(renewalKey(id), {
      kind: "value",
      app: state.app.id,
      at: started,
      value: new Renewal(failure),
      bytes: 0,
    });
  const evaluationOf = (
    state: InvocationSnapshot,
    id: string,
    evaluated: Effect.Effect<OwnListing, AppEvaluationFailed | AppProviderFailed | ResolveError>,
    retain: boolean,
  ) => {
    const identity = { app: state.app.id, version: state.version.id };
    const timedOut = (elapsedMs: number, running: boolean) =>
      new ToolListingTimedOut({ ...identity, elapsedMs, running });
    const busy = (waitedMs: number) => new ToolListingBusy({ ...identity, waitedMs });
    const pendingLoad = (started: number): PendingLoad => ({
      started,
      waiters: 0,
      overdue: false,
      unwatched: makeHandoff(),
      done: makeHandoff(),
      ...(room === undefined ? {} : { room: makeLoadRoom() }),
    });
    const spent = (load: PendingLoad, at: number) => at - load.started - (load.room?.waited ?? 0);

    const quickFailures = Effect.map(cache.get(id), (known) =>
      known?.kind === "value" && known.value instanceof Failed ? known.value.quickInARow : 0,
    );
    const keep = (outcome: Outcome, load: PendingLoad) =>
      Effect.gen(function* () {
        if (outcome instanceof Evaluated) {
          yield* Effect.annotateCurrentSpan(outcome.sizes);
          if (partial(outcome.listed.listing.routers)) return;
          if (retain)
            return yield* cache.set(id, {
              kind: "value",
              app: state.app.id,
              at: load.started,
              value: outcome.listed,
              bytes: outcome.bytes,
            });
          if ((yield* quickFailures) > 0) cache.forget(id);
          return;
        }
        if (!(outcome instanceof Failed)) return;
        const quick =
          outcome.error._tag !== "ToolListingTimedOut" &&
          spent(load, outcome.at) < policy.slowFailureMillis;
        if (passing(outcome.error, quick)) return;
        const current = yield* cache.get(id);
        if (
          current?.kind === "value" &&
          current.value instanceof Listed &&
          outcome.at - current.at < policy.maxStaleMillis
        )
          return;
        yield* cache.set(id, {
          kind: "value",
          app: state.app.id,
          at: load.started,
          value: quick
            ? new Failed(outcome.error, outcome.at, (yield* quickFailures) + 1)
            : outcome,
          bytes: 0,
        });
      });
    const store = (outcome: Outcome, load: PendingLoad) =>
      outcome instanceof Evaluated && !partial(outcome.listed.listing.routers)
        ? options.declarations
            .persist(
              state.app.id,
              id,
              Effect.succeed({
                at: load.started,
                json: outcome.json,
                until: load.started + policy.maxStaleMillis,
              }),
            )
            .pipe(Effect.andThen(index(state, id, outcome.listed.listing, load.started)))
        : Effect.void;
    const unwatched = (load: PendingLoad) =>
      Effect.gen(function* () {
        yield* Effect.sleep(policy.loadMillis);
        while (true) {
          const left = policy.loadMillis - spent(load, yield* Clock.currentTimeMillis);
          if (left <= 0 && load.room?.waiting !== true) break;
          yield* Effect.sleep(Math.max(left, 1_000));
        }
        if (load.waiters > 0) yield* load.unwatched.await;
        const at = yield* Clock.currentTimeMillis;
        return new Failed(timedOut(spent(load, at), false), at) as Outcome;
      });
    const answered = (load: PendingLoad) => {
      const own = load.room;
      if (room === undefined || own === undefined) return evaluated;
      const refused = makeHandoff<number>();
      return evaluated.pipe(
        Effect.provideService(
          ListingAdmission,
          admission({
            hold: own.hold,
            waitMillis: room.waitMillis,
            yields: () => own.readers === 0,
            before: Effect.sync(() => {
              own.waiting = true;
            }),
            after: (waitedMs) =>
              Effect.sync(() => {
                own.waiting = false;
                own.waited += waitedMs;
              }),
            refused: (waitedMs) => Effect.andThen(refused.settle(waitedMs), Effect.never),
          }),
        ),
        Effect.raceFirst(Effect.flatMap(refused.await, (waitedMs) => Effect.fail(busy(waitedMs)))),
      );
    };
    const run = (load: PendingLoad, owner: "host" | "reader", leaveRoom: Effect.Effect<void>) =>
      answered(load).pipe(
        Effect.flatMap((listing) =>
          Effect.sync((): Outcome => new Evaluated(shareOwnListing(listing), load.room)).pipe(
            Effect.withSpan("sdk.tools.listing.share"),
          ),
        ),
        Effect.catch((error) =>
          Clock.currentTimeMillis.pipe(
            Effect.map((at): Outcome =>
              error._tag === "AppEvaluationFailed" || error._tag === "AppProviderFailed"
                ? new Failed(error, at)
                : new Unkept(error),
            ),
          ),
        ),
        Effect.raceFirst(unwatched(load)),
        Effect.tap((outcome) => keep(outcome, load)),
        Effect.interruptible,
        Effect.onExit((exit) =>
          Effect.gen(function* () {
            if (Exit.isSuccess(exit)) return yield* load.done.settle(exit.value);
            const at = yield* Clock.currentTimeMillis;
            if (
              load.room?.waiting !== true &&
              ((owner === "host" && Cause.hasInterruptsOnly(exit.cause)) ||
                spent(load, at) >= policy.loadMillis)
            )
              yield* keep(new Failed(timedOut(spent(load, at), false), at), load);
            cache.end(id, load);
            yield* load.done.settle(new Stopped(spent(load, at)));
          }),
        ),
        Effect.flatMap((outcome) => Effect.interruptible(store(outcome, load))),
        Effect.ensuring(Effect.sync(() => cache.end(id, load))),
        Effect.ensuring(leaveRoom),
        Effect.withSpan("sdk.tools.listing.evaluate"),
        Effect.uninterruptible,
      );
    const refresh = (chars: number) =>
      Effect.uninterruptible(
        Effect.gen(function* () {
          if (background === undefined || cache.pending(id) !== undefined) return;
          const started = yield* Clock.currentTimeMillis;
          const counted = room !== undefined && savedListingBytes(chars) > room.freeBytes;
          const refreshed = counted ? cache.room.refreshing(room, started) : Effect.void;
          if (refreshed === undefined) return;
          const load = pendingLoad(started);
          cache.begin(id, load);
          const leaveRoom = load.room?.share() ?? Effect.void;
          const work = Effect.ensuring(run(load, "host", leaveRoom), refreshed);
          if (yield* withParentSpanByIds(background(work))) return;
          yield* refreshed;
          yield* leaveRoom;
          cache.end(id, load);
          yield* load.done.settle(new Stopped(0));
        }),
      );
    return { timedOut, busy, pendingLoad, spent, run, refresh };
  };
  const readAt = (
    state: InvocationSnapshot,
    evaluate: Evaluate,
    read: ListingRead = {},
    earlier?: PendingLoad,
  ) => {
    const use = read.room;
    if (use === undefined)
      return Effect.scopedWith((scope) => readIn(scope, state, evaluate, read, earlier));
    if (useRoom !== undefined) use.page = (bytes) => cache.room.page(useRoom, bytes);
    return Effect.flatMap(Scope.fork(use.scope), (scope) =>
      readIn(scope, state, evaluate, read, earlier).pipe(
        Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
      ),
    );
  };
  const readIn = (
    scope: Scope.Scope,
    state: InvocationSnapshot,
    evaluate: Evaluate,
    read: ListingRead,
    earlier: PendingLoad | undefined,
  ) =>
    Effect.gen(function* () {
      const evaluated = (
        read.resolved === undefined
          ? resolveWithDegraded(state, options.resolveAccount, options.resolveAccountEach)
          : Effect.succeed(read.resolved)
      ).pipe(Effect.flatMap(evaluate));
      const now = yield* Clock.currentTimeMillis;
      if (policy.maxStaleMillis <= 0) return { listing: yield* evaluated, at: now };
      const id = yield* options.declarations.key("tools.list", state);
      const authorize =
        read.authorized === true
          ? Effect.succeed("ready" as const)
          : options.declarations.authorize(state);
      const { timedOut, busy, pendingLoad, spent, run, refresh } = evaluationOf(
        state,
        id,
        evaluated,
        read.retain !== false,
      );
      const roomWaitMillis = read.roomWaitMillis ?? room?.waitMillis ?? 0;
      const outcome = (value: unknown, at: number) =>
        Effect.gen(function* () {
          if (value instanceof Evaluated) return { listing: value.listed.listing, at };
          if (value instanceof Failed || value instanceof Unkept)
            return yield* Effect.fail(value.error);
          const elapsed = value instanceof Stopped ? value.elapsedMs : 0;
          return yield* Effect.fail(timedOut(elapsed, false));
        });
      const attend = (load: PendingLoad) =>
        Effect.suspend(() => {
          if (load.room === undefined) return Effect.succeed(undefined);
          if (read.hosted !== true) load.room.readers += 1;
          const leave = load.room.share();
          return Effect.as(Scope.addFinalizer(scope, leave ?? Effect.void), leave);
        });
      const join = (load: PendingLoad) =>
        Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            load.waiters += 1;
            const leave = yield* attend(load);
            const bound = read.reportRunningAfterMillis;
            const done = yield* restore(load.done.await).pipe(
              Effect.onInterrupt(() =>
                Clock.currentTimeMillis.pipe(
                  Effect.map((at) => {
                    if (bound !== undefined && at - load.started >= bound / 2) load.overdue = true;
                  }),
                ),
              ),
              Effect.ensuring(
                Effect.suspend(() => {
                  load.waiters -= 1;
                  if (load.room !== undefined && read.hosted !== true) load.room.readers -= 1;
                  return load.waiters === 0
                    ? Clock.currentTimeMillis.pipe(
                        Effect.flatMap((at) =>
                          spent(load, at) >= policy.loadMillis
                            ? load.unwatched.settle(undefined)
                            : Effect.void,
                        ),
                      )
                    : Effect.void;
                }),
              ),
              Effect.exit,
            );
            const answer = Effect.gen(function* () {
              yield* authorize;
              if (Exit.isFailure(done)) return yield* Effect.failCause(done.cause);
              if (leave === undefined && done.value instanceof Evaluated)
                yield* takeRoom(done.value.listed, done.value.bytes / 2);
              return yield* outcome(done.value, load.started);
            });
            return yield* restore(answer).pipe(Effect.onInterrupt(() => leave ?? Effect.void));
          }),
        );

      const refreshes = read.refreshStale !== false;
      const servable = (at: number) =>
        (read.newerThan === undefined || at > read.newerThan) &&
        (now - at < policy.freshMillis ||
          (now - at < policy.maxStaleMillis && (background !== undefined || !refreshes)));
      const saved = makeLoadRoom();
      const leaveSaved = saved.share() ?? Effect.void;
      yield* Scope.addFinalizer(scope, leaveSaved);
      const inRoom = (listed: Listed, chars: number) =>
        Effect.suspend(() => {
          if (useRoom === undefined || savedListingBytes(chars) <= useRoom.freeBytes)
            return Effect.succeed(true);
          const leave = listed.room?.share();
          return leave === undefined
            ? Effect.succeed(false)
            : Effect.as(Scope.addFinalizer(scope, leave), true);
        });
      const takeRoom = (listed: Listed, chars: number) =>
        Effect.gen(function* () {
          if (yield* inRoom(listed, chars)) return;
          const again = makeLoadRoom();
          yield* Scope.addFinalizer(scope, again.share() ?? Effect.void);
          const full = makeHandoff<number>();
          const admit = admission({
            hold: again.hold,
            waitMillis: roomWaitMillis,
            refused: (waitedMs) => Effect.andThen(full.settle(waitedMs), Effect.never),
          });
          yield* Effect.raceFirst(
            admit?.({ bytes: savedListingBytes(chars) }) ?? Effect.void,
            Effect.flatMap(full.await, (waitedMs) => Effect.fail(busy(waitedMs))),
          );
          listed.room = again;
        });
      const serve = (
        {
          at,
          value: listed,
          chars,
        }: { readonly at: number; readonly value: Listed; readonly chars: number },
        source: "memory" | "durable",
      ) =>
        Effect.gen(function* () {
          if ((yield* authorize) === "partial") return undefined;
          const stale = now - at >= policy.freshMillis;
          yield* Effect.annotateCurrentSpan({
            "executor.declarations.cache": stale ? "stale" : "hit",
            "executor.declarations.source": source,
            "executor.declarations.age_ms": now - at,
          });
          if (stale && refreshes) yield* refresh(chars);
          return { listing: listed.listing, at };
        });

      const keptListing = cache
        .get(id)
        .pipe(
          Effect.map((entry) =>
            entry?.kind === "value" &&
            (entry.value instanceof Listed || entry.value instanceof Failed)
              ? { at: entry.at, value: entry.value, chars: entry.bytes / 2 }
              : undefined,
          ),
        );
      if (read.followChanges !== false) yield* options.declarations.followChanges(state.app.id);
      const early = yield* keptListing;
      if (
        early?.value instanceof Listed &&
        servable(early.at) &&
        (yield* inRoom(early.value, early.chars))
      ) {
        const served = yield* serve({ ...early, value: early.value }, "memory");
        if (served !== undefined) return served;
      }
      const before = cache.pending(id) ?? earlier;
      const found = makeHandoff<void>();
      const refused = makeHandoff<number>();
      const usable = (at: number) => servable(at) && !cache.outdated(state.app.id, at);
      const admitted = useAdmission({
        hold: saved.hold,
        waitMillis: roomWaitMillis,
        wanted: usable,
        seen: Effect.asVoid(found.settle(undefined)),
        refused: (waitedMs) => Effect.andThen(refused.settle(waitedMs), Effect.never),
      });
      const recalling = yield* Effect.forkChild(
        options.declarations.recall(state.app.id, id).pipe(
          Effect.provideService(ListingAdmission, admitted),
          Effect.flatMap((recalled) =>
            Effect.gen(function* () {
              if (recalled === undefined || !usable(recalled.at)) return undefined;
              const value = yield* recalledListing(state, id, recalled);
              if (value !== undefined) value.room = saved;
              return value === undefined
                ? undefined
                : { at: recalled.at, value, chars: recalled.json.length };
            }),
          ),
          Effect.tap((recalled) => (recalled === undefined ? leaveSaved : Effect.void)),
          Effect.raceFirst(
            Effect.flatMap(refused.await, (waitedMs) => Effect.fail(busy(waitedMs))),
          ),
        ),
      );
      yield* Scope.addFinalizer(scope, Fiber.interrupt(recalling));
      const headStart = yield* Fiber.join(recalling).pipe(
        refreshes ? Effect.timeoutOption(durableHeadStartMillis) : Effect.map(Option.some),
      );
      const recalled =
        Option.isNone(headStart) && found.isSettled()
          ? Option.some(yield* Fiber.join(recalling))
          : headStart;
      if (Option.isSome(recalled) && recalled.value !== undefined) {
        const served = yield* serve(recalled.value, "durable");
        if (served !== undefined) return served;
      }
      const stopRecalling = Effect.andThen(Fiber.interrupt(recalling), leaveSaved);
      const orRecalled = <E, R>(evaluation: Effect.Effect<Served, E, R>) =>
        Option.isSome(recalled)
          ? evaluation
          : Effect.gen(function* () {
              const first = yield* Effect.raceFirst(
                evaluation,
                Effect.flatMap(Fiber.join(recalling), (saved) =>
                  saved === undefined
                    ? Effect.never
                    : Effect.flatMap(serve(saved, "durable"), (served) =>
                        served === undefined ? Effect.never : Effect.succeed({ served }),
                      ),
                ),
              );
              if ("served" in first) return first.served;
              yield* stopRecalling;
              return first;
            });
      const kept = yield* keptListing;
      if (kept?.value instanceof Listed && servable(kept.at)) {
        yield* takeRoom(kept.value, kept.chars);
        const served = yield* serve({ ...kept, value: kept.value }, "memory");
        if (served !== undefined) return served;
      }
      if (kept?.value instanceof Failed && read.reportRunningAfterMillis !== undefined) {
        const checkedAt = yield* Clock.currentTimeMillis;
        const age = checkedAt - kept.value.at;
        if (age >= 0 && age < policy.freshMillis) {
          if ((yield* authorize) === "ready") {
            yield* Effect.annotateCurrentSpan("executor.declarations.cache", "failed");
            if (checkedAt >= kept.value.retryAt) yield* refresh(0);
            return yield* Effect.fail(kept.value.error);
          }
        }
      }
      const shared = (load: PendingLoad | undefined) =>
        load === undefined || (load.done.isSettled() && cache.outdated(state.app.id, load.started))
          ? undefined
          : load;
      const running = shared(cache.pending(id));
      const ended = shared(before);
      if (running === undefined && ended !== undefined) {
        yield* Effect.annotateCurrentSpan("executor.declarations.cache", "joined");
        return yield* orRecalled(join(ended));
      }
      if (running !== undefined) {
        const elapsed = now - running.started;
        const bound = read.reportRunningAfterMillis;
        if (
          bound !== undefined &&
          !running.done.isSettled() &&
          (running.overdue || elapsed >= bound)
        ) {
          yield* authorize;
          yield* Effect.annotateCurrentSpan("executor.declarations.cache", "running");
          return yield* Effect.fail(timedOut(elapsed, true));
        }
        yield* Effect.annotateCurrentSpan("executor.declarations.cache", "joined");
        return yield* orRecalled(join(running));
      }
      yield* Effect.annotateCurrentSpan("executor.declarations.cache", "miss");
      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const load = pendingLoad(now);
          cache.begin(id, load);
          const leaveRoom = load.room?.share() ?? Effect.void;
          const detached =
            background !== undefined && (yield* background(run(load, "host", leaveRoom)));
          if (detached) return yield* restore(orRecalled(join(load)));
          yield* stopRecalling;
          load.waiters += 1;
          yield* attend(load);
          yield* run(load, read.hosted === true ? "host" : "reader", leaveRoom);
          return yield* restore(outcome(yield* load.done.await, load.started));
        }),
      );
    }).pipe(
      Effect.withSpan("sdk.tools.listing", {
        attributes: { "executor.app.id": state.app.id },
      }),
    );
  const renew = (
    state: InvocationSnapshot,
    id: string,
    listing: ToolSearchListing,
    evaluate: Evaluate,
    rows: number,
    failure: AppEvaluationFailed | AppProviderFailed | undefined,
  ) =>
    Effect.gen(function* () {
      if (background === undefined || cache.pending(id) !== undefined) return;
      if (!cache.renewing()) return;
      const work = Effect.gen(function* () {
        const started = yield* Clock.currentTimeMillis;
        yield* renewal(id, state, started, failure);
        yield* readAt(state, evaluate, {
          refreshStale: false,
          retain: false,
          hosted: true,
          newerThan: rows,
        }).pipe(
          Effect.timeoutOption(policy.loadMillis),
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.void,
              onSome: (found) =>
                found.at >= started
                  ? Effect.void
                  : indexOnce(state, listing, found.listing, found.at).pipe(Effect.ignore),
            }),
          ),
          Effect.catch((error) =>
            error._tag === "AppEvaluationFailed" || error._tag === "AppProviderFailed"
              ? renewal(id, state, started, error)
              : Effect.void,
          ),
        );
      }).pipe(
        Effect.ensuring(Effect.sync(cache.renewed)),
        Effect.withSpan("sdk.tools.searchable.renewal", {
          attributes: { "executor.app.id": state.app.id },
        }),
      );
      if (!(yield* background(work))) cache.renewed();
    });
  const searchablePrefetch = (owner: OwnerId, states: ReadonlyArray<InvocationSnapshot>) =>
    Effect.gen(function* () {
      if (policy.maxStaleMillis <= 0 || states.length === 0)
        return states.map((): SearchableAhead | undefined => undefined);
      const reads = yield* Effect.forEach(states, (state) =>
        Effect.map(options.declarations.key("tools.list", state), (id) => ({
          state,
          listing: ToolSearchListing.make(id),
          running: cache.pending(id),
        })),
      );
      yield* Effect.forEach(
        new Set(states.map((state) => state.app.id)),
        (app) => options.declarations.followChanges(app),
        { concurrency: "unbounded", discard: true },
      );
      const [kept, access] = yield* Effect.all(
        [search.listings(reads), options.declarations.authorizeAll(owner, states)],
        { concurrency: "unbounded" },
      );
      return reads.map(({ running }, index): SearchableAhead | undefined => {
        const outcome = access[index];
        return outcome === undefined ? undefined : { running, kept: kept[index], access: outcome };
      });
    }).pipe(Effect.withSpan("sdk.tools.searchable.prefetch"));
  return {
    searchablePrefetch,
    hostApi: options.declarations.hostApi,
    read: (state: InvocationSnapshot, evaluate: Evaluate, read: ListingRead = {}) =>
      readAt(state, evaluate, read).pipe(Effect.map(({ listing }) => listing)),
    kept: (state: InvocationSnapshot) =>
      Effect.gen(function* () {
        if (policy.maxStaleMillis <= 0) return Effect.succeed<ToolListing | undefined>(undefined);
        const id = yield* options.declarations.key("tools.list", state);
        const fresh = (at: number) =>
          Clock.currentTimeMillis.pipe(
            Effect.map(
              (now) => now - at < policy.maxStaleMillis && !cache.outdated(state.app.id, at),
            ),
          );
        const memory = yield* cache.get(id);
        if (memory?.kind === "value" && memory.value instanceof Listed && (yield* fresh(memory.at)))
          return Effect.succeed<ToolListing | undefined>(memory.value.listing);
        const beyond: Effect.Effect<ToolListing | undefined> = Effect.scopedWith((scope) =>
          Effect.gen(function* () {
            const recalled = yield* options.declarations.recall(state.app.id, id).pipe(
              Effect.provideService(
                ListingAdmission,
                useAdmission({
                  hold: yield* held(scope),
                  waitMillis: listingRoomCallWaitMillis,
                  refused: () => Effect.succeed("unwanted" as const),
                }),
              ),
            );
            if (recalled === undefined || !(yield* fresh(recalled.at))) return undefined;
            return (yield* recalledListing(state, id, recalled))?.listing;
          }),
        ).pipe(
          Effect.tap((listing) =>
            Effect.annotateCurrentSpan("executor.declarations.recalled", listing !== undefined),
          ),
          Effect.withSpan("sdk.tools.listing.recall", {
            attributes: { "executor.app.id": state.app.id },
          }),
        );
        return beyond;
      }).pipe(
        Effect.withSpan("sdk.tools.listing.kept", {
          attributes: { "executor.app.id": state.app.id },
        }),
      ),
    whole: <A, E, R>(state: InvocationSnapshot, evaluation: Effect.Effect<A, E, R>) =>
      room === undefined
        ? evaluation
        : Effect.scopedWith((scope) =>
            Effect.gen(function* () {
              const refused = makeHandoff<number>();
              return yield* evaluation.pipe(
                Effect.provideService(
                  ListingAdmission,
                  admission({
                    hold: yield* held(scope),
                    waitMillis: room.waitMillis,
                    refused: (waitedMs) => Effect.andThen(refused.settle(waitedMs), Effect.never),
                  }),
                ),
                Effect.raceFirst(
                  Effect.flatMap(refused.await, (waitedMs) =>
                    Effect.fail(
                      new ToolListingBusy({
                        app: state.app.id,
                        version: state.version.id,
                        waitedMs,
                      }),
                    ),
                  ),
                ),
              );
            }),
          ),
    patient: <A, E, R>(evaluation: Effect.Effect<A, E, R>) =>
      room === undefined
        ? evaluation
        : Effect.scopedWith((scope) =>
            Effect.flatMap(held(scope), (hold) =>
              Effect.provideService(
                evaluation,
                ListingAdmission,
                admission({
                  hold,
                  waitMillis: Number.POSITIVE_INFINITY,
                  refused: () => Effect.never,
                }),
              ),
            ),
          ),
    searchable: (
      state: InvocationSnapshot,
      evaluate: Evaluate,
      read: ListingRead = {},
      ahead?: SearchableAhead,
    ) =>
      Effect.gen(function* () {
        const id = yield* options.declarations.key("tools.list", state);
        const listing = ToolSearchListing.make(id);
        const now = yield* Clock.currentTimeMillis;
        const running = ahead === undefined ? cache.pending(id) : ahead.running;
        if (ahead === undefined) yield* options.declarations.followChanges(state.app.id);
        const [kept, access] =
          policy.maxStaleMillis <= 0
            ? ([undefined, undefined] as const)
            : ahead !== undefined
              ? ([ahead.kept, ahead.access] as const)
              : yield* Effect.all(
                  [
                    search.listing(state, listing),
                    Effect.result(options.declarations.authorize(state)),
                  ],
                  { concurrency: "unbounded" },
                );
        yield* Effect.annotateCurrentSpan("executor.search.read_ahead", ahead !== undefined);
        if (
          ahead !== undefined &&
          access !== undefined &&
          Result.isFailure(access) &&
          Schema.is(OAuthReconnectRequired)(access.failure)
        )
          return yield* Effect.fail(reconnectReported(state)(access.failure));
        const gated: Evaluate = (context) =>
          Effect.gen(function* () {
            const queued = yield* Clock.currentTimeMillis;
            return yield* searchFillGate.withPermits(1)(
              Effect.gen(function* () {
                yield* Effect.annotateCurrentSpan({
                  "executor.search.fill.wait_ms": (yield* Clock.currentTimeMillis) - queued,
                  "executor.search.fill.limit": searchFillLimit,
                });
                return yield* evaluate(context);
              }),
            );
          }).pipe(Effect.withSpan("sdk.tools.searchable.cold-fill"));
        const memory = yield* cache.get(id);
        const newer =
          memory?.kind === "value" &&
          memory.value instanceof Listed &&
          kept !== undefined &&
          memory.at > kept.at;
        if (
          kept !== undefined &&
          access !== undefined &&
          (Result.isFailure(access) || access.success === "ready") &&
          now - kept.at < policy.maxStaleMillis &&
          !cache.outdated(state.app.id, kept.at) &&
          !newer &&
          !partial(kept.routers)
        ) {
          yield* Effect.fromResult(access);
          if (kept.superseded === null || (yield* search.revive(listing))) {
            const aged = now - kept.at >= policy.renewMillis;
            const last = yield* cache.get(renewalKey(id));
            const renewed =
              last?.kind === "value" && last.value instanceof Renewal && last.at > kept.at
                ? { at: last.at, failure: last.value.failure }
                : undefined;
            yield* Effect.annotateCurrentSpan({
              "executor.search.rows": aged ? "aged" : "kept",
              "executor.search.rows.age_ms": now - kept.at,
            });
            if (aged && (renewed === undefined || now - renewed.at >= renewalRetryMillis))
              yield* renew(state, id, listing, evaluate, kept.at, renewed?.failure);
            return {
              listing,
              routers: kept.routers,
              ...(renewed?.failure === undefined
                ? {}
                : { stale: { listedAt: kept.at, failure: renewed.failure } }),
            };
          }
        }
        yield* Effect.annotateCurrentSpan(
          "executor.search.rows",
          kept === undefined
            ? "missing"
            : kept.superseded !== null
              ? "removed"
              : partial(kept.routers)
                ? "partial"
                : "stale",
        );
        const routers = yield* withListingUse((use) =>
          Effect.gen(function* () {
            const found = yield* readAt(
              state,
              gated,
              { ...read, retain: false, room: use },
              running,
            );
            yield* indexOnce(state, listing, found.listing, found.at).pipe(
              Effect.mapError(
                () => new ToolSearchUnavailable({ app: state.app.id, reason: "unsaved" }),
              ),
            );
            return found.listing.routers;
          }),
        );
        return { listing, routers };
      }).pipe(
        Effect.withSpan("sdk.tools.searchable", {
          attributes: { "executor.app.id": state.app.id },
        }),
      ),
  };
};
export type Listings = ReturnType<typeof makeListings>;
