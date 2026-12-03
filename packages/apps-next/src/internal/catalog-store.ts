import { Cause, Clock, Deferred, Duration, Effect, Option, Schema, Semaphore } from "effect";
import { KeyValueStore } from "effect/persistence";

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
 */
export const Pointer = Schema.Struct({
  revision: Schema.String,
  storedAt: Schema.Number,
  pieces: Schema.Record(Schema.String, Schema.Number),
  meta: Schema.optionalKey(Schema.Unknown),
  previous: Schema.optionalKey(Schema.String),
  failures: Schema.optionalKey(Schema.Number),
  retryAt: Schema.optionalKey(Schema.Number),
});
export type Pointer = typeof Pointer.Type;

const decodePointer = Schema.decodeUnknownOption(Schema.fromJsonString(Pointer));

const remembered = 32;

const cachesOf = new WeakMap<object, Map<string, unknown>>();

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
    failure: { readonly failures: number; readonly retryAt: number },
  ) => Effect.Effect<void, KeyValueStore.KeyValueStoreError>;
}

/**
 * The store for one catalog, under `namespace`. Decoded pieces are kept in memory, the 32 most
 * recently read across every catalog on the same `KeyValueStore`, however many catalogs (one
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
    const cache = cachesOf.get(store) ?? new Map<string, unknown>();
    cachesOf.set(store, cache);
    const locks = locksOf.get(store) ?? new Map<string, Semaphore.Semaphore>();
    locksOf.set(store, locks);
    const lock = locks.get(namespace) ?? Semaphore.makeUnsafe(1);
    locks.set(namespace, lock);
    const remember = (key: string, value: unknown) => {
      cache.delete(key);
      cache.set(key, value);
      for (const oldest of cache.keys()) {
        if (cache.size <= remembered) break;
        cache.delete(oldest);
      }
      return value;
    };
    const writePointer = (pointer: Omit<Pointer, "storedAt" | "failures" | "retryAt">) =>
      Effect.gen(function* () {
        const { failures: _failures, retryAt: _retryAt, ...kept } = pointer as Pointer;
        const stored: Pointer = { ...kept, storedAt: yield* Clock.currentTimeMillis };
        yield* store.set(pointerKey, JSON.stringify(stored));
        return stored;
      });
    const readPointer = Effect.map(store.get(pointerKey), (text) =>
      text === undefined ? undefined : Option.getOrUndefined(decodePointer(text)),
    );
    return {
      pointer: readPointer,
      piece: (revision, kind, index) => {
        const key = pieceKey(revision, kind, index);
        if (cache.has(key)) return Effect.succeed(remember(key, cache.get(key)));
        return Effect.flatMap(store.getUint8Array(key), (bytes) =>
          bytes === undefined
            ? Effect.succeed(undefined)
            : Effect.map(gunzip(bytes), (text) => remember(key, JSON.parse(text))),
        );
      },
      publish: (revision, pieces, meta) =>
        lock.withPermit(
          Effect.gen(function* () {
            const previous = yield* readPointer;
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
            const pointer = yield* writePointer({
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
            const current = yield* readPointer;
            if (current === undefined || current.revision !== pointer.revision)
              return current ?? pointer;
            return yield* writePointer(current);
          }),
        ),
      failed: (pointer, failure) =>
        lock.withPermit(
          Effect.gen(function* () {
            const current = yield* readPointer;
            if (current === undefined || current.revision !== pointer.revision) return;
            yield* store.set(pointerKey, JSON.stringify({ ...current, ...failure }));
          }),
        ),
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

/** The first wait after a failed refresh; each failure in a row doubles it, up to `maxRetryAfter`. */
export const firstRetryAfter = Duration.seconds(30);

export const maxRetryAfter = Duration.hours(1);

/** How long after `failures` failed refreshes in a row the next one may start. */
export const retryAfter = (failures: number) =>
  Duration.min(
    Duration.times(firstRetryAfter, 2 ** Math.min(Math.max(failures - 1, 0), 16)),
    maxRetryAfter,
  );

const inBackground = { count: 0, settled: Deferred.makeUnsafe<void>() };

/**
 * How many refreshes `kept` started in the background are still running in this isolate. The
 * runtime counts them as work in flight, so the host keeps the app until they end.
 */
export const backgroundRefreshes = () => inBackground.count;

/** Done once no refresh `kept` started in the background is running. */
export const backgroundSettled: Effect.Effect<void> = Effect.suspend(() =>
  inBackground.count === 0 ? Effect.void : Deferred.await(inBackground.settled),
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
 * detached fiber, which outlives the request ({@link backgroundRefreshes}); without it, the
 * listing refreshes inside its request. With `noteFailure`, a failed refresh of a usable copy
 * is noted on its pointer, and no listing refreshes that copy again before its `retryAt`
 * ({@link retryAfter}): a dead document costs one attempt per wait, not one per listing.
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
      | ((
          stored: Pointer,
          failure: { readonly failures: number; readonly retryAt: number },
        ) => Effect.Effect<void, unknown, R>)
      | undefined;
  },
): Effect.Effect<Pointer, E, R> =>
  Effect.gen(function* () {
    if (stored === undefined) return yield* options.refresh(undefined);
    const now = yield* Clock.currentTimeMillis;
    const age = now - stored.storedAt;
    if (age < Duration.toMillis(options.freshFor) || !options.waits) return stored;
    const usable = age < Duration.toMillis(Duration.sum(options.freshFor, options.staleFor));
    if (usable && stored.retryAt !== undefined && now < stored.retryAt) return stored;
    const noted = (error: E) =>
      Effect.gen(function* () {
        yield* Effect.logWarning(options.failed(error));
        if (options.noteFailure === undefined) return;
        const failures = (stored.failures ?? 0) + 1;
        const at = yield* Clock.currentTimeMillis;
        yield* options
          .noteFailure(stored, {
            failures,
            retryAt: at + Duration.toMillis(retryAfter(failures)),
          })
          .pipe(Effect.ignore);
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
    if (inBackground.count++ === 0) inBackground.settled = Deferred.makeUnsafe<void>();
    yield* attempt.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logWarning("a background catalog refresh failed", cause),
      ),
      Effect.ensuring(
        Effect.suspend(() =>
          --inBackground.count === 0
            ? Deferred.succeed(inBackground.settled, undefined)
            : Effect.void,
        ),
      ),
      Effect.forkDetach,
    );
    return stored;
  });
