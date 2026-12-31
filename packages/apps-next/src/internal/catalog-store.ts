import {
  Cause,
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Fiber,
  Option,
  Schema,
  Semaphore,
} from "effect";
import { KeyValueStore } from "effect/persistence";
import { keep, type Bound, type Sized } from "./bounded-memory.ts";

/**
 * A compiled catalog kept in the app's `KeyValueStore` (the `apps_key_value` table), in
 * today's pointer-and-pieces layout: a pointer names the current revision and how many
 * pieces of each kind it stored, and each piece is gzipped JSON under
 * `<namespace>/<revision>/<kind>/<index>`. A reader fetches the pointer and only the pieces
 * it needs. Publishing writes every piece before the pointer and keeps the revision it
 * replaced, removing only the one before that, so a reader holding the last pointer while one
 * publish runs still finds its pieces. A touch refreshes the pointer only while it still names
 * the same revision. A failed refresh is noted on the pointer (`failures`, `retryAt`) without
 * changing `storedAt`, so the copy ages as before while the next refresh waits until `retryAt`.
 * A background refresh is noted that way before it runs, and the note goes when it succeeds, so
 * one that ends without a word has been noted too.
 */
export const Pointer = Schema.Struct({
  revision: Schema.String,
  storedAt: Schema.Number,
  pieces: Schema.Record(Schema.String, Schema.Number),
  meta: Schema.optionalKey(Schema.Unknown),
  previous: Schema.optionalKey(Schema.String),
  failures: Schema.optionalKey(Schema.Number),
  retryAt: Schema.optionalKey(Schema.Number),
  /** The build of the app that noted `failures` and `retryAt`: another build starts afresh. */
  notedBy: Schema.optionalKey(Schema.String),
  /** Where a shared catalog's pieces are: see `makeShared`. */
  content: Schema.optionalKey(Schema.String),
});
export type Pointer = typeof Pointer.Type;

/** What a refresh that did not succeed leaves on its pointer. */
export type Note = Pick<Pointer, "failures" | "retryAt" | "notedBy">;

const decodePointer = Schema.decodeUnknownOption(Schema.fromJsonString(Pointer));

/**
 * How many decoded pieces each `KeyValueStore` keeps, and how much JSON text they may hold
 * between them. A large document's operation reaches more than a hundred definition buckets, so
 * a small count lets an operation evict the buckets it reads for itself; 256 pieces within 8 MB
 * keeps a document that size hot while bounding what one isolate holds.
 */
const remembered: Bound = { entries: 256, size: 8_000_000 };

/** Decoded pieces kept per `KeyValueStore`, each sized by the length of its JSON text. */
const cachesOf = new WeakMap<object, Map<string, Sized<unknown>>>();

const locksOf = new WeakMap<object, Map<string, Semaphore.Semaphore>>();

const gzip = (text: string) =>
  Effect.promise(() =>
    new Response(new Blob([text]).stream().pipeThrough(new CompressionStream("gzip")))
      .arrayBuffer()
      .then((buffer) => new Uint8Array(buffer)),
  );

const gunzip = (bytes: Uint8Array) =>
  Effect.promise(() =>
    new Response(
      new Blob([bytes as Uint8Array<ArrayBuffer>])
        .stream()
        .pipeThrough(new DecompressionStream("gzip")),
    ).text(),
  );

const memoryOf = (store: object) => {
  const cache = cachesOf.get(store) ?? new Map<string, Sized<unknown>>();
  cachesOf.set(store, cache);
  return cache;
};

const lockOf = (store: object, name: string) => {
  const locks = locksOf.get(store) ?? new Map<string, Semaphore.Semaphore>();
  locksOf.set(store, locks);
  const lock = locks.get(name) ?? Semaphore.makeUnsafe(1);
  locks.set(name, lock);
  return lock;
};

/** What a catalog's background refresh needs of the database its store is in. */
export interface Database {
  /** Runs an effect with nothing else reaching the database between its reads and its writes. */
  readonly atomically: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, unknown, R>;
  /** Runs an effect outside a transaction the caller has open. */
  readonly apart: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
}

/**
 * The app's database, which the runtime gives: every call has a store and locks of its own, so of
 * two calls that read the same pointer only the database can tell who came first. Without one, a
 * single process holds the store and its lock is enough.
 */
export const CurrentDatabase = Context.Reference<Database | undefined>(
  "apps/CatalogStore/Database",
  { defaultValue: () => undefined },
);

/**
 * Note `failure` on the pointer under `key` for a refresh about to run, unless it is no longer
 * the pointer `read` or another refresh of it is already noted: `true` for the one that may run.
 */
const beginRefresh = (
  store: KeyValueStore.KeyValueStore,
  key: string,
  lock: Semaphore.Semaphore,
  read: Pointer,
  failure: Note,
) => {
  const begin = Effect.gen(function* () {
    const stored = yield* readPointer(store, key);
    if (
      stored === undefined ||
      stored.revision !== read.revision ||
      stored.storedAt !== read.storedAt ||
      stored.retryAt !== read.retryAt
    )
      return false;
    yield* store.set(key, JSON.stringify({ ...stored, ...failure }));
    return true;
  });
  return Effect.flatMap(CurrentDatabase, (database) =>
    database === undefined ? lock.withPermit(begin) : database.atomically(begin),
  );
};

const readPointer = (store: KeyValueStore.KeyValueStore, key: string) =>
  Effect.map(store.get(key), (text) =>
    text === undefined ? undefined : Option.getOrUndefined(decodePointer(text)),
  );

/** Write `pointer` under `key`, stored now, with no failed refresh noted on it. */
const writePointer = (
  store: KeyValueStore.KeyValueStore,
  key: string,
  pointer: Omit<Pointer, "storedAt" | keyof Note>,
) =>
  Effect.gen(function* () {
    const {
      failures: _failures,
      retryAt: _retryAt,
      notedBy: _notedBy,
      ...kept
    } = pointer as Pointer;
    const stored: Pointer = { ...kept, storedAt: yield* Clock.currentTimeMillis };
    yield* store.set(key, JSON.stringify(stored));
    return stored;
  });

/** One piece, decoded, through the memory of the most recently read on `store`. */
const readPiece = (store: KeyValueStore.KeyValueStore, key: string) => {
  const cache = memoryOf(store);
  const kept = cache.get(key);
  if (kept !== undefined) return Effect.succeed(keep(cache, key, kept, remembered));
  return Effect.flatMap(store.getUint8Array(key), (bytes) =>
    bytes === undefined
      ? Effect.succeed(undefined)
      : Effect.map(gunzip(bytes), (text) =>
          keep(cache, key, { value: JSON.parse(text), size: text.length }, remembered),
        ),
  );
};

export interface CatalogStore {
  readonly pointer: Effect.Effect<Pointer | undefined, KeyValueStore.KeyValueStoreError>;
  readonly piece: (
    revision: string,
    kind: string,
    index: number,
  ) => Effect.Effect<unknown, KeyValueStore.KeyValueStoreError>;
  readonly publish: (
    revision: string,
    pieces: Readonly<Record<string, ReadonlyArray<unknown>>>,
    meta?: unknown,
  ) => Effect.Effect<Pointer, KeyValueStore.KeyValueStoreError>;
  readonly touch: (pointer: Pointer) => Effect.Effect<Pointer, KeyValueStore.KeyValueStoreError>;
  /**
   * Note a failed refresh of `pointer`: `failures` in a row, the next not before `retryAt`.
   * Only while the store still names the same revision; `storedAt` is kept.
   */
  readonly failed: (
    pointer: Pointer,
    failure: Note,
  ) => Effect.Effect<void, KeyValueStore.KeyValueStoreError>;
  /**
   * Note a refresh of `pointer` as failed before it runs, for a refresh that ends without saying
   * so. `true` when this caller may run it, `false` when the store no longer holds `pointer` as
   * it was read: another caller refreshed it or is refreshing it.
   */
  readonly begin: (pointer: Pointer, failure: Note) => Effect.Effect<boolean, unknown>;
}

/**
 * The store for one catalog, under `namespace`. Decoded pieces are kept in memory, the most
 * recently read across every catalog on the same `KeyValueStore` within
 * {@link remembered} pieces and characters of JSON, however many catalogs (one
 * per member, for a catalog read with each member's account) the app's copy has read; a piece
 * never changes once written, as its key names its namespace and revision.
 */
export const make = (
  namespace: string,
): Effect.Effect<CatalogStore, never, KeyValueStore.KeyValueStore> =>
  Effect.map(KeyValueStore.KeyValueStore, (store) => {
    const pointerKey = `${namespace}/pointer`;
    const pieceKey = (revision: string, kind: string, index: number) =>
      `${namespace}/${revision}/${kind}/${index}`;
    const lock = lockOf(store, namespace);
    const current = readPointer(store, pointerKey);
    return {
      pointer: current,
      piece: (revision, kind, index) => readPiece(store, pieceKey(revision, kind, index)),
      publish: (revision, pieces, meta) =>
        lock.withPermit(
          Effect.gen(function* () {
            const previous = yield* current;
            for (const [kind, values] of Object.entries(pieces))
              for (const [index, value] of values.entries())
                yield* store.set(
                  pieceKey(revision, kind, index),
                  yield* gzip(JSON.stringify(value)),
                );
            const kept =
              previous === undefined
                ? undefined
                : previous.revision === revision
                  ? previous.previous
                  : previous.revision;
            const pointer = yield* writePointer(store, pointerKey, {
              revision,
              pieces: Object.fromEntries(
                Object.entries(pieces).map(([kind, values]) => [kind, values.length]),
              ),
              ...(meta === undefined ? {} : { meta }),
              ...(kept === undefined ? {} : { previous: kept }),
            });
            const older = previous?.previous;
            if (older !== undefined && older !== revision && older !== kept)
              yield* store.clearPrefix(`${namespace}/${older}/`);
            return pointer;
          }),
        ),
      touch: (pointer) =>
        lock.withPermit(
          Effect.gen(function* () {
            const stored = yield* current;
            if (stored === undefined || stored.revision !== pointer.revision)
              return stored ?? pointer;
            return yield* writePointer(store, pointerKey, stored);
          }),
        ),
      failed: (pointer, failure) =>
        lock.withPermit(
          Effect.gen(function* () {
            const stored = yield* current;
            if (stored === undefined || stored.revision !== pointer.revision) return;
            yield* store.set(pointerKey, JSON.stringify({ ...stored, ...failure }));
          }),
        ),
      begin: (pointer, failure) => beginRefresh(store, pointerKey, lock, pointer, failure),
    };
  });

const Holders = Schema.fromJsonString(Schema.Array(Schema.String));
const decodeHolders = Schema.decodeUnknownOption(Holders);

/**
 * A catalog kept per holder (a member, or the app's own client) whose pieces are kept once per
 * content: each holder's pointer is under `namespace`, and the pieces of a revision under
 * `content`, shared by every holder whose catalog is exactly that revision. Five members reading
 * the same schema keep one copy of it.
 *
 * **Details**
 *
 * - A revision must name its content (a hash of it), as `revisionOf` gives: holders share the
 *   pieces of a revision without reading them, and nothing a holder reads is named by anything
 *   but its own pointer.
 * - Each revision keeps the list of holders whose pointer names it, under
 *   `<content>/<revision>/holders`, written after its pieces, so a revision with holders has all
 *   its pieces. Publishing a revision that has holders writes no piece. When a holder moves to
 *   another revision it leaves the old one's list, and a revision nobody holds is removed. A
 *   reader holding the old pointer meanwhile finds no piece and reads the pointer again.
 * - Only a pointer naming `content` is this layout's: an earlier per-holder layout's pointer reads
 *   as nothing stored, and the first publish removes its pieces.
 * - Every change to `content` runs under one lock, across holders.
 */
export const makeShared = (
  namespace: string,
  content: string,
): Effect.Effect<CatalogStore, never, KeyValueStore.KeyValueStore> =>
  Effect.map(KeyValueStore.KeyValueStore, (store) => {
    const pointerKey = `${namespace}/pointer`;
    const holdersKey = (revision: string) => `${content}/${revision}/holders`;
    const pieceKey = (revision: string, kind: string, index: number) =>
      `${content}/${revision}/${kind}/${index}`;
    const lock = lockOf(store, content);
    const ours = (pointer: Pointer | undefined) =>
      pointer !== undefined && pointer.content === content ? pointer : undefined;
    const holders = (revision: string) =>
      Effect.map(store.get(holdersKey(revision)), (text) =>
        text === undefined ? [] : Option.getOrElse(decodeHolders(text), () => []),
      );
    const leave = (revision: string) =>
      Effect.gen(function* () {
        const left = (yield* holders(revision)).filter((holder) => holder !== namespace);
        if (left.length === 0) yield* store.clearPrefix(`${content}/${revision}/`);
        else yield* store.set(holdersKey(revision), JSON.stringify(left));
      });
    return {
      pointer: Effect.map(readPointer(store, pointerKey), ours),
      piece: (revision, kind, index) => readPiece(store, pieceKey(revision, kind, index)),
      publish: (revision, pieces, meta) =>
        lock.withPermit(
          Effect.gen(function* () {
            const previous = yield* readPointer(store, pointerKey);
            const held = yield* holders(revision);
            if (held.length === 0)
              for (const [kind, values] of Object.entries(pieces))
                for (const [index, value] of values.entries())
                  yield* store.set(
                    pieceKey(revision, kind, index),
                    yield* gzip(JSON.stringify(value)),
                  );
            if (!held.includes(namespace))
              yield* store.set(holdersKey(revision), JSON.stringify([...held, namespace]));
            const pointer = yield* writePointer(store, pointerKey, {
              revision,
              content,
              pieces: Object.fromEntries(
                Object.entries(pieces).map(([kind, values]) => [kind, values.length]),
              ),
              ...(meta === undefined ? {} : { meta }),
            });
            if (previous !== undefined && ours(previous) === undefined) {
              yield* store.clearPrefix(`${namespace}/${previous.revision}/`);
              if (previous.previous !== undefined)
                yield* store.clearPrefix(`${namespace}/${previous.previous}/`);
            } else if (previous !== undefined && previous.revision !== revision)
              yield* leave(previous.revision);
            return pointer;
          }),
        ),
      touch: (pointer) =>
        lock.withPermit(
          Effect.gen(function* () {
            const current = ours(yield* readPointer(store, pointerKey));
            if (current === undefined || current.revision !== pointer.revision)
              return current ?? pointer;
            return yield* writePointer(store, pointerKey, current);
          }),
        ),
      failed: (pointer, failure) =>
        lock.withPermit(
          Effect.gen(function* () {
            const current = ours(yield* readPointer(store, pointerKey));
            if (current === undefined || current.revision !== pointer.revision) return;
            yield* store.set(pointerKey, JSON.stringify({ ...current, ...failure }));
          }),
        ),
      begin: (pointer, failure) => beginRefresh(store, pointerKey, lock, pointer, failure),
    };
  });

/** FNV-1a: stable across copies and releases, as a stored layout requires. */
export const bucketOf = (name: string, count: number) => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < name.length; index++) {
    hash ^= name.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % count;
};

const bucketBytes = 64_000;
const bucketLimit = 1_500_000;
const pageBytes = 1_000_000;

/** Named values in hash buckets of about 64 KB, doubling their count while one passes 1.5 MB. */
export const bucketize = <A>(entries: ReadonlyArray<readonly [string, A]>) => {
  const sized = entries.map(
    ([name, value]) => [name, value, JSON.stringify(value).length] as const,
  );
  const total = sized.reduce((sum, [, , bytes]) => sum + bytes, 0);
  for (let count = Math.max(1, Math.ceil(total / bucketBytes)); ; count *= 2) {
    const buckets = Array.from({ length: count }, () => ({
      values: {} as Record<string, A>,
      size: 0,
      bytes: 0,
    }));
    for (const [name, value, bytes] of sized) {
      const bucket = buckets[bucketOf(name, count)];
      if (bucket === undefined) continue;
      bucket.values[name] = value;
      bucket.size++;
      bucket.bytes += bytes;
    }
    if (count >= sized.length || buckets.every((b) => b.bytes <= bucketLimit || b.size === 1))
      return buckets.map((bucket) => bucket.values);
  }
};

/** Consecutive pages of at most 1 MB of JSON. */
export const paginate = <A>(values: ReadonlyArray<A>) => {
  const pages: Array<Array<A>> = [[]];
  let bytes = 0;
  for (const value of values) {
    const size = JSON.stringify(value).length;
    const page = pages[pages.length - 1];
    if (page !== undefined && page.length > 0 && bytes + size > pageBytes) {
      pages.push([value]);
      bytes = size;
    } else {
      page?.push(value);
      bytes += size;
    }
  }
  return pages;
};

/** A revision name for content: the hex SHA-256 of its text. */
export const revisionOf = (text: string) =>
  Effect.promise(() =>
    crypto.subtle
      .digest("SHA-256", new TextEncoder().encode(text))
      .then((digest) =>
        [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join(""),
      ),
  );

/**
 * How long a background refresh may run, from its start, before it is stopped, and how long a
 * request waits for one once its answer is out. Its note holds the next refresh back for
 * `firstRetryAfter` from the same start, which has to be the longer of the two, or a second
 * refresh could start beside the first. The app host takes a request's report until 30 seconds
 * after its answer, and Cloudflare lets its work run on for as long, so waiting, closing and
 * reporting have to fit in that.
 */
export const longestRefresh = Duration.seconds(20);

/** How long a call that answers only once it has ended waits for one: its caller waits too. */
export const longestRefreshBeforeAnswer = Duration.seconds(10);

/** The first wait after a failed refresh; each failure in a row doubles it, up to `maxRetryAfter`. */
export const firstRetryAfter = Duration.seconds(30);

export const maxRetryAfter = Duration.hours(1);

/** The build of the app this call runs, or `undefined` outside a host. */
export const CurrentBuild = Context.Reference<string | undefined>("apps/CatalogStore/Build", {
  defaultValue: () => undefined,
});

/** How long after `failures` failed refreshes in a row the next one may start. */
export const retryAfter = (failures: number) =>
  Duration.min(
    Duration.times(firstRetryAfter, 2 ** Math.min(Math.max(failures - 1, 0), 16)),
    maxRetryAfter,
  );

/** The refreshes `kept` started in the background that are still running. */
export interface BackgroundRefreshes {
  count: number;
  settled: Deferred.Deferred<void>;
  readonly fibers: Set<Fiber.Fiber<unknown>>;
}

export const makeBackgroundRefreshes = (): BackgroundRefreshes => ({
  count: 0,
  settled: Deferred.makeUnsafe(),
  fibers: new Set(),
});

/**
 * Where `kept` counts the refreshes it starts. The runtime gives every call its own, so a call
 * waits for the refreshes it started and for no other call's: an isolate serves many calls, and a
 * refresh ends unfinished, without a word, when the platform ends its call.
 */
export const CurrentBackgroundRefreshes = Context.Reference<BackgroundRefreshes>(
  "apps/CatalogStore/BackgroundRefreshes",
  { defaultValue: makeBackgroundRefreshes },
);

/** Done once none of `refreshes` is running. */
export const settledRefreshes = (refreshes: BackgroundRefreshes): Effect.Effect<void> =>
  Effect.suspend(() => (refreshes.count === 0 ? Effect.void : Deferred.await(refreshes.settled)));

/** Stop every one of `refreshes` still running, for a call that waits no longer. */
export const stopRefreshes = (refreshes: BackgroundRefreshes): Effect.Effect<void> =>
  Effect.suspend(() => Fiber.interruptAll([...refreshes.fibers]));

/** Done once no refresh `kept` started here in the background is running. */
export const backgroundSettled: Effect.Effect<void> = Effect.flatMap(
  CurrentBackgroundRefreshes,
  settledRefreshes,
);

/**
 * The pointer a reader uses, by the shared freshness rule: a stored copy younger than
 * `freshFor` is used as it is. Older, a request that `waits` (a listing) refreshes it; if the
 * refresh fails and the copy is younger than `freshFor + staleFor`, the copy is used and the
 * failure is logged as a warning, and older the failure is the answer. A request that does not
 * wait (a call) uses whatever is stored. With nothing stored, every request refreshes. A failure
 * `final` accepts (one caused by the caller, such as nobody being signed in or an unlinked
 * account) is the answer even when the copy is usable.
 *
 * With `background`, a listing given a usable copy answers it at once and refreshes in a
 * detached fiber, which outlives the request ({@link BackgroundRefreshes}); without it, the
 * listing refreshes inside its request. With `noteFailure`, a failed refresh of a usable copy
 * is noted on its pointer, and no listing refreshes that copy again before its `retryAt`
 * ({@link retryAfter}): a dead document costs one attempt per wait, not one per listing. Only
 * the build that noted it is held back, so a deploy is followed by a fresh attempt. With
 * `begin`, a background refresh is noted as failed before it runs and runs only if `begin` says
 * so: of listings that find the same old copy at once, one refreshes it, and a refresh cut off
 * before it could say anything holds back the next like one that failed. A background refresh
 * runs for {@link longestRefresh} at most.
 */
export const kept = <E, R>(
  stored: Pointer | undefined,
  options: {
    readonly freshFor: Duration.Duration;
    readonly staleFor: Duration.Duration;
    readonly waits: boolean;
    readonly refresh: (stored: Pointer | undefined) => Effect.Effect<Pointer, E, R>;
    readonly failed: (error: E) => string;
    readonly final?: ((error: E) => boolean) | undefined;
    readonly background?: boolean | undefined;
    readonly noteFailure?:
      | ((stored: Pointer, failure: Note) => Effect.Effect<void, unknown, R>)
      | undefined;
    readonly begin?:
      | ((stored: Pointer, failure: Note) => Effect.Effect<boolean, unknown, R>)
      | undefined;
  },
): Effect.Effect<Pointer, E, R> =>
  Effect.gen(function* () {
    if (stored === undefined) return yield* options.refresh(undefined);
    const now = yield* Clock.currentTimeMillis;
    const age = now - stored.storedAt;
    if (age < Duration.toMillis(options.freshFor) || !options.waits) return stored;
    const usable = age < Duration.toMillis(Duration.sum(options.freshFor, options.staleFor));
    const build = yield* CurrentBuild;
    const own = stored.notedBy === build;
    if (usable && own && stored.retryAt !== undefined && now < stored.retryAt) return stored;
    const failures = (own ? (stored.failures ?? 0) : 0) + 1;
    const failure = Effect.map(Clock.currentTimeMillis, (at) => ({
      failures,
      retryAt: at + Duration.toMillis(retryAfter(failures)),
      ...(build === undefined ? {} : { notedBy: build }),
    }));
    const noted = (error: E) =>
      Effect.gen(function* () {
        yield* Effect.logWarning(options.failed(error));
        if (options.noteFailure === undefined) return;
        yield* options.noteFailure(stored, yield* failure).pipe(Effect.ignore);
      });
    const attempt = options
      .refresh(stored)
      .pipe(
        Effect.catch((error) =>
          usable && !(options.final?.(error) ?? false)
            ? Effect.as(noted(error), stored)
            : Effect.fail(error),
        ),
      );
    if (!usable || options.background !== true) return yield* attempt;
    const { begin } = options;
    const begun =
      begin === undefined
        ? Effect.succeed(true)
        : Effect.flatMap(failure, (unlessItSucceeds) => begin(stored, unlessItSucceeds));
    const database = yield* CurrentDatabase;
    const running = yield* CurrentBackgroundRefreshes;
    if (running.count++ === 0) running.settled = Deferred.makeUnsafe();
    const fiber = yield* Effect.flatMap(begun, (mayRun) => (mayRun ? attempt : Effect.void)).pipe(
      Effect.timeoutOrElse({
        duration: longestRefresh,
        orElse: () =>
          Effect.logWarning("a background catalog refresh took too long and was stopped"),
      }),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logWarning("a background catalog refresh failed", cause),
      ),
      Effect.ensuring(
        Effect.suspend(() =>
          --running.count === 0 ? Deferred.succeed(running.settled, undefined) : Effect.void,
        ),
      ),
      (refreshing) => (database === undefined ? refreshing : database.apart(refreshing)),
      Effect.forkDetach,
    );
    running.fibers.add(fiber);
    fiber.addObserver(() => running.fibers.delete(fiber));
    return stored;
  });
