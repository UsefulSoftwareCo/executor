/** Revisioned catalog storage shared by remote protocols. Executables are never persisted. */
import { CacheError, CachePublication, cacheLimits } from "@executor-js/app-cache";
import { Deferred, Duration, Effect, Exit, Fiber, Result, Schema, Scope } from "effect";
import { Base64, Hex } from "effect/encoding";
import type { AccountCredential, AppCache, CacheLoadContext } from "../contracts/cache.ts";
import { JsonObject, type JsonValue } from "../contracts/schema.ts";
import { fromPromise, method, toPromise } from "./authoring.ts";
import { getWithReads, type CacheWithReads } from "./cache.ts";
import { wrap } from "./schema.ts";

export interface CatalogCacheOptions {
  /** The app's cache. An account's catalog is kept in that account's scope. */
  readonly cache?: AppCache;
  /** Reuse metadata for this duration. Defaults to five minutes. */
  readonly freshFor?: Duration.Input;
  /** Serve retained metadata while refreshing. Defaults to one day. */
  readonly staleFor?: Duration.Input;
  /** Await a fresh revision at an explicit logical connection or refresh boundary. */
  readonly revalidate?: boolean;
}
/** Whose catalog a remote router reads, and the headers, such as credentials, it sends. */
export type CatalogAccount = AccountCredential<{
  /** Headers for this account's requests, such as its credentials. */
  readonly headers?: Readonly<Record<string, string>>;
}>;

/** Why a read cannot use its account's scope. */
export type CatalogScopeProblem = "missing-account" | "unselected-account";

/**
 * The cache an account's catalog lives in: the account's own scope, which token renewals keep.
 * `credential` is what the read sends, such as headers or a token; it never enters a key. A
 * credential without an account, or an account the app was not given, fails with `invalid`.
 */
export const catalogScope = <E>(
  options: {
    readonly cache?: AppCache | undefined;
    readonly account?: { readonly id: string } | undefined;
  },
  credential: unknown,
  invalid: (problem: CatalogScopeProblem) => E,
): Effect.Effect<AppCache | undefined, E> => {
  const { account, cache } = options;
  if (account === undefined)
    return credential === undefined
      ? Effect.succeed(cache)
      : Effect.fail(invalid("missing-account"));
  if (cache === undefined) return Effect.succeed(undefined);
  return Effect.try({
    try: () => cache.forAccount(account),
    catch: () => invalid("unselected-account"),
  });
};

const schema = <A>(decoder: Schema.Decoder<A>) => wrap(decoder, false);
/** Part writes a refresh keeps in flight at once. */
const flushConcurrency = 4;

/** Base64 expands three bytes to four characters. Leave room for the cache envelope. */
const chunkBytes = Math.floor((cacheLimits.entryBytes - 100_000) / 4) * 3;
const chunksPerBatch = Math.min(
  cacheLimits.batchEntries,
  Math.floor(cacheLimits.batchBytes / cacheLimits.entryBytes),
);
const chunkBatches = (count: number) =>
  Array.from({ length: Math.ceil(count / chunksPerBatch) }, (_, batch) => {
    const offset = batch * chunksPerBatch;
    return Array.from({ length: Math.min(chunksPerBatch, count - offset) }, (_, i) => offset + i);
  });
const invalidChunk = () => new CacheError({ reason: "invalid" });
const compressCatalog = (json: string) =>
  // oxlint-disable-next-line executor/authored-code-through-adapter -- Compression Streams
  Effect.tryPromise({
    try: async () =>
      new Uint8Array(
        await new Response(
          new Blob([json]).stream().pipeThrough(new CompressionStream("gzip")),
        ).arrayBuffer(),
      ),
    catch: invalidChunk,
  });
const decompressCatalog = (bytes: Uint8Array<ArrayBuffer>[]) =>
  // oxlint-disable-next-line executor/authored-code-through-adapter -- Compression Streams
  Effect.tryPromise({
    try: () =>
      new Response(new Blob(bytes).stream().pipeThrough(new DecompressionStream("gzip"))).text(),
    catch: invalidChunk,
  });

/** What a chunk of this many bytes takes up in a batch, with room for its key and envelope. */
const storedBytes = (bytes: number) => Math.ceil(bytes / 3) * 4 + 1_000;
/** The value packed in these chunks; undefined when one is missing or they are damaged. */
const unpack = <B>(chunks: readonly (string | undefined)[], decoder: Schema.Decoder<B>) =>
  Effect.gen(function* () {
    const bytes: Uint8Array<ArrayBuffer>[] = [];
    for (const chunk of chunks) {
      if (chunk === undefined) return undefined;
      bytes.push(new Uint8Array(yield* Effect.fromResult(Base64.decode(chunk))));
    }
    return yield* Schema.decodeUnknownEffect(decoder)(yield* decompressCatalog(bytes));
  }).pipe(Effect.orElseSucceed(() => undefined));

/**
 * The revision this isolate last saw for each catalog, by the store key of its manifest. That key
 * is a digest of the cache's scope and the catalog's key, so each account selection an app Worker
 * serves keeps its own entry. Resolving a tool reads its part under this revision in the same
 * round trip as the manifest, and uses it only when the store's manifest names that revision. A
 * part's key holds its revision, unique to the publication, so it is the part a separate read
 * would return. Any other revision costs that separate read, as every call made before. Only
 * opaque identifiers are kept: no app data, account or key.
 */
const seenRevisions = new Map<string, string>();
const seenLimit = 256;
const seen = (key: string, revision: string) => {
  seenRevisions.delete(key);
  seenRevisions.set(key, revision);
  if (seenRevisions.size > seenLimit) {
    const oldest = seenRevisions.keys().next();
    if (oldest.done !== true) seenRevisions.delete(oldest.value);
  }
};
const PartCount = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: cacheLimits.totalEntries }),
);
const Stored = Schema.Struct({
  revision: Schema.String,
  pages: PartCount,
  summaries: PartCount,
});
/** Only the current catalog carries a header. Keep its predecessor for overlapping readers. */
const Manifest = Schema.Struct({
  ...Stored.fields,
  header: Schema.optionalKey(JsonObject),
  digest: Schema.optionalKey(Schema.String),
  previous: Schema.optionalKey(Stored),
});
type Manifest = typeof Manifest.Type;

const requireParts = <B>(parts: B | undefined) =>
  parts === undefined
    ? Effect.fail(new CacheError({ reason: "unavailable" }))
    : Effect.succeed(parts);

/**
 * One load: the tools, and optionally a record describing the whole catalog. `renewed` says the
 * kept catalog is still the current one and its parts were renewed, so `tools` is not used.
 */
export interface CatalogLoad<A> {
  readonly tools: readonly A[];
  readonly header?: JsonObject;
  readonly renewed?: boolean;
}
/** The catalog a refresh replaces, read only when its loader asks for it. */
export interface KeptCatalog<A> {
  readonly header: JsonObject | undefined;
  readonly tools: Effect.Effect<readonly A[], unknown>;
  /**
   * Keep every part of an item catalog for another retention period without unpacking it. False
   * when a part is gone, so the catalog has to be loaded again.
   */
  readonly renew: Effect.Effect<boolean, unknown>;
}
/** One item of an item catalog: its summary, and a load that reads only its own parts. */
export interface CatalogEntry<A, S> {
  readonly summary: S;
  readonly digest: string;
  /** Undefined when a part is missing or damaged. */
  readonly load: (cache: AppCache) => Effect.Effect<A | undefined, unknown>;
}
export const catalogCache = <A extends { readonly name: string }, S>(
  options: Omit<CatalogCacheOptions, "cache"> & {
    /** The scope from `catalogScope`; undefined keeps discovery invocation-local. */
    readonly cache: AppCache | undefined;
    readonly prefix: readonly JsonValue[];
    readonly schema: Schema.Decoder<A>;
    /** A complete catalog whose individual items can exceed the cache's entry limit. */
    readonly chunked?: boolean;
    /**
     * Compress each item of a chunked catalog on its own, beside an index of their summaries, so
     * one item is read without the others. `digest` names an item's contents in that index.
     */
    readonly items?: { readonly digest: (item: A) => Effect.Effect<string, unknown> };
    /** Schema-free projection stored beside the full pages, so browsing never reads schemas. */
    readonly summary: { readonly schema: Schema.Decoder<S>; readonly of: (tool: A) => S };
    /** Past `freshFor`, serve the kept catalog while refreshing, or refresh first. */
    readonly stale?: "serve" | "revalidate";
    /** Optional extra cache keys piggybacked onto the single resolve round trip. */
    readonly extraReads?: () => readonly JsonValue[];
    readonly onExtraReads?: (values: readonly unknown[]) => void;
    /**
     * Load the catalog. A refresh also gets the catalog it replaces, if one is kept, so a source
     * that can confirm it is unchanged need not load it again.
     */
    readonly load: (
      context?: CacheLoadContext,
      kept?: Effect.Effect<KeptCatalog<A> | undefined, unknown>,
    ) => Effect.Effect<CatalogLoad<A>, unknown>;
  },
) =>
  Effect.gen(function* () {
    const cache: CacheWithReads | undefined = options.cache;
    const items = options.chunked ? options.items : undefined;
    const layout = items ? "items-current" : options.chunked ? "chunks-current" : "current";
    const key: JsonValue = [...options.prefix, layout];
    const part = (revision: string, kind: string, name: string | number): JsonValue => [
      ...options.prefix,
      revision,
      kind,
      name,
    ];
    const freshFor = options.freshFor ?? "5 minutes";
    const staleFor = options.staleFor ?? "1 day";
    const retention =
      Duration.toMillis(Duration.fromInputUnsafe(freshFor)) +
      Duration.toMillis(Duration.fromInputUnsafe(staleFor)) +
      300_000;
    const local = yield* Effect.cached(options.load());
    const pages = <B>(
      cache: NonNullable<CatalogCacheOptions["cache"]>,
      revision: string,
      kind: "page" | "summary",
      count: number,
      decoder: Schema.Decoder<B>,
    ) =>
      Effect.gen(function* () {
        const batches = yield* Effect.forEach(
          Array.from({ length: Math.ceil(count / 4) }, (_, batch) => batch * 4),
          (offset) =>
            fromPromise(method(cache, "readMany"), "cache")(
              Array.from({ length: Math.min(4, count - offset) }, (_, index) =>
                part(revision, kind, offset + index),
              ),
              schema(Schema.Array(decoder)),
            ),
          { concurrency: "unbounded" },
        );
        const values: B[] = [];
        for (const page of batches.flat()) {
          if (page === undefined) return undefined;
          values.push(...page);
        }
        return values;
      });
    const Index = Schema.fromJsonString(
      Schema.Struct({
        items: Schema.Array(
          Schema.Struct({
            summary: options.summary.schema,
            digest: Schema.String,
            first: PartCount,
            count: PartCount,
            bytes: Schema.Int,
          }),
        ),
      }),
    );
    const readChunks = (cache: AppCache, keys: readonly JsonValue[]) =>
      fromPromise(method(cache, "readMany"), "cache")(keys, schema(Schema.String));
    const storedIndex = (cache: AppCache, { revision, summaries }: typeof Stored.Type) =>
      Effect.forEach(
        chunkBatches(summaries),
        (indices) =>
          readChunks(
            cache,
            indices.map((index) => part(revision, "summary", index)),
          ),
        { concurrency: flushConcurrency },
      ).pipe(
        Effect.flatMap((batches) => unpack(batches.flat(), Index)),
        Effect.map((index) => index?.items),
      );
    type IndexItem = (typeof Index.Type)["items"][number];
    /** Chunk numbers of whole items, packed into batches the cache accepts. */
    const itemBatches = (index: readonly IndexItem[]) => {
      const batches: number[][] = [];
      let batch: number[] = [];
      let size = 0;
      for (const item of index)
        for (let offset = 0; offset < item.count; offset++) {
          const bytes = storedBytes(Math.min(chunkBytes, item.bytes - offset * chunkBytes));
          if (
            batch.length &&
            (batch.length >= cacheLimits.batchEntries || size + bytes > cacheLimits.batchBytes)
          ) {
            batches.push(batch);
            batch = [];
            size = 0;
          }
          batch.push(item.first + offset);
          size += bytes;
        }
      if (batch.length) batches.push(batch);
      return batches;
    };
    const storedItems = (
      cache: AppCache,
      { revision }: typeof Stored.Type,
      index: readonly IndexItem[],
    ) =>
      Effect.gen(function* () {
        const chunks = new Map<number, string | undefined>();
        yield* Effect.forEach(
          itemBatches(index),
          (indices) =>
            readChunks(
              cache,
              indices.map((chunk) => part(revision, "chunk", chunk)),
            ).pipe(
              Effect.map((values) => {
                for (const [at, chunk] of indices.entries()) chunks.set(chunk, values[at]);
              }),
            ),
          { concurrency: flushConcurrency, discard: true },
        );
        const loaded: A[] = [];
        for (const { first, count } of index) {
          const own = Array.from({ length: count }, (_, offset) => chunks.get(first + offset));
          const item = yield* unpack(own, Schema.fromJsonString(options.schema));
          if (item === undefined) return undefined;
          loaded.push(item);
        }
        return loaded;
      });
    const storedTools = (
      cache: AppCache,
      manifest: Manifest,
    ): Effect.Effect<readonly A[] | undefined, unknown> =>
      items
        ? storedIndex(cache, manifest).pipe(
            Effect.flatMap((index) =>
              index === undefined ? Effect.succeed(undefined) : storedItems(cache, manifest, index),
            ),
          )
        : options.chunked
          ? Effect.gen(function* () {
              const batches = yield* Effect.forEach(
                chunkBatches(manifest.pages),
                (indices) =>
                  fromPromise(method(cache, "readMany"), "cache")(
                    indices.map((index) => part(manifest.revision, "chunk", index)),
                    schema(Schema.String),
                  ),
                { concurrency: flushConcurrency },
              );
              const bytes: Uint8Array<ArrayBuffer>[] = [];
              for (const chunk of batches.flat()) {
                if (chunk === undefined) return undefined;
                const decoded = Base64.decode(chunk);
                if (Result.isFailure(decoded)) return yield* invalidChunk();
                bytes.push(new Uint8Array(decoded.success));
              }
              const json = yield* decompressCatalog(bytes);
              const { tools } = yield* Schema.decodeUnknownEffect(
                Schema.fromJsonString(Schema.Struct({ tools: Schema.Array(options.schema) })),
              )(json);
              return tools;
            })
          : pages(cache, manifest.revision, "page", manifest.pages, options.schema);
    const published = (cache: AppCache) =>
      fromPromise(method(cache, "read"), "cache")(key, schema(Manifest));

    const removeParts = (
      invalidate: (key: JsonValue) => Effect.Effect<void, unknown>,
      keys: readonly JsonValue[],
    ) =>
      Effect.forEach(keys, (key) => invalidate(key).pipe(Effect.ignore), {
        concurrency: flushConcurrency,
        discard: true,
      });
    const evict = (cache: AppCache, { revision, pages, summaries }: typeof Stored.Type) =>
      Effect.gen(function* () {
        const keys: JsonValue[] = [];
        if (options.chunked) {
          for (let index = 0; index < pages; index++) keys.push(part(revision, "chunk", index));
          for (let index = 0; index < summaries; index++)
            keys.push(part(revision, "summary", index));
        } else {
          for (let index = 0; index < pages; index++) {
            const page = part(revision, "page", index);
            const tools = yield* fromPromise(method(cache, "read"), "cache")(
              page,
              schema(Schema.Array(Schema.Struct({ name: Schema.String }))),
            ).pipe(Effect.orElseSucceed(() => undefined));
            for (const { name } of tools ?? []) keys.push(part(revision, "tool", name));
            keys.push(page);
          }
          for (let index = 0; index < summaries; index++)
            keys.push(part(revision, "summary", index));
        }
        yield* removeParts(fromPromise(method(cache, "invalidate"), "cache"), keys);
      });
    /** Write every part of an item catalog back as it is, one batch at a time. */
    const renew = (cache: AppCache, manifest: Manifest) =>
      Effect.gen(function* () {
        const index = yield* storedIndex(cache, manifest);
        if (index === undefined) return false;
        const batches = [
          ...chunkBatches(manifest.summaries).map((indices) =>
            indices.map((at) => part(manifest.revision, "summary", at)),
          ),
          ...itemBatches(index).map((indices) =>
            indices.map((at) => part(manifest.revision, "chunk", at)),
          ),
        ];
        for (const keys of batches) {
          const values = yield* readChunks(cache, keys);
          const entries: { key: JsonValue; value: JsonValue }[] = [];
          for (const [at, key] of keys.entries()) {
            const value = values[at];
            if (value === undefined) return false;
            entries.push({ key, value });
          }
          yield* fromPromise(method(cache, "write"), "cache")(entries, retention);
        }
        return true;
      });
    const refresh = (context: CacheLoadContext) =>
      Effect.gen(function* () {
        const prior = yield* Effect.cached(published(context.cache));
        const kept = prior.pipe(
          Effect.map((manifest) =>
            manifest === undefined
              ? undefined
              : {
                  header: manifest.header,
                  tools: storedTools(context.cache, manifest).pipe(Effect.flatMap(requireParts)),
                  renew: items ? renew(context.cache, manifest) : Effect.succeed(false),
                },
          ),
        );
        const { tools, header, renewed } = yield* options.load(context, kept);
        if (renewed === true) return yield* prior.pipe(Effect.flatMap(requireParts));
        const described = items
          ? yield* Effect.forEach(tools, (tool) =>
              items
                .digest(tool)
                .pipe(
                  Effect.map((digest) => ({ tool, digest, summary: options.summary.of(tool) })),
                ),
            )
          : [];
        const serialized = JSON.stringify({
          tools: items ? described.map(({ summary, digest }) => ({ summary, digest })) : tools,
          header: header ?? null,
        });
        const chunks = options.chunked && !items ? yield* compressCatalog(serialized) : undefined;
        // oxlint-disable-next-line executor/authored-code-through-adapter -- Web Crypto
        const digest = yield* Effect.tryPromise({
          try: () =>
            crypto.subtle.digest("SHA-256", chunks ?? new TextEncoder().encode(serialized)),
          catch: (error) => error,
        });
        const hash = Hex.encode(new Uint8Array(digest));
        const current = yield* prior;
        const unchanged = current?.digest === hash;
        if (items && unchanged && (yield* renew(context.cache, current))) return current;
        const reused = unchanged && !items;
        const revision = reused ? current.revision : crypto.randomUUID();
        if (!reused && current?.previous && current.previous.revision !== current.revision)
          yield* evict(context.cache, current.previous);
        const previous = reused
          ? current.previous
          : current?.digest === undefined
            ? undefined
            : { revision: current.revision, pages: current.pages, summaries: current.summaries };
        const publication = {
          revision,
          digest: hash,
          ...(previous === undefined ? {} : { previous }),
        };
        type Part = { key: JsonValue; value: JsonValue };
        const staged: JsonValue[] = [];
        if (!reused) {
          const attempt = yield* CachePublication;
          const scope = attempt?.scope ?? (yield* Effect.scope);
          yield* Scope.addFinalizerExit(scope, (exit) => {
            if (Exit.isSuccess(exit)) return Effect.void;
            if (attempt === undefined)
              return removeParts(fromPromise(method(context.cache, "invalidate"), "cache"), staged);
            return Effect.gen(function* () {
              const value = yield* attempt.retainedValue;
              if (value !== undefined) {
                const live = yield* Schema.decodeUnknownEffect(Manifest)(value);
                if (live.revision === revision || live.previous?.revision === revision) return;
              }
              yield* removeParts(attempt.invalidate, staged);
            }).pipe(Effect.ignore);
          });
        }
        const stage = (entries: Part[]) => {
          if (!reused) for (const entry of entries) staged.push(entry.key);
          return fromPromise(method(context.cache, "write"), "cache")(entries, retention);
        };
        if (items) {
          const index: IndexItem[] = [];
          let pages = 0;
          let batch: Part[] = [];
          let batchBytes = 0;
          const append = (entry: Part, bytes: number) =>
            Effect.gen(function* () {
              if (
                batch.length &&
                (batch.length >= cacheLimits.batchEntries ||
                  batchBytes + bytes > cacheLimits.batchBytes)
              ) {
                yield* stage(batch);
                batch = [];
                batchBytes = 0;
              }
              batch.push(entry);
              batchBytes += bytes;
            });
          const appendAll = (kind: "chunk" | "summary", from: number, bytes: Uint8Array) =>
            Effect.gen(function* () {
              const count = Math.ceil(bytes.byteLength / chunkBytes);
              for (let at = 0; at < count; at++) {
                const chunk = bytes.subarray(at * chunkBytes, (at + 1) * chunkBytes);
                yield* append(
                  { key: part(revision, kind, from + at), value: Base64.encode(chunk) },
                  storedBytes(chunk.byteLength),
                );
              }
              return count;
            });
          for (const { tool, digest, summary } of described) {
            const bytes = yield* compressCatalog(JSON.stringify(tool));
            const count = yield* appendAll("chunk", pages, bytes);
            index.push({ summary, digest, first: pages, count, bytes: bytes.byteLength });
            pages += count;
          }
          const summaries = yield* appendAll(
            "summary",
            0,
            yield* compressCatalog(JSON.stringify({ items: index })),
          );
          yield* stage(batch);
          return {
            ...publication,
            pages,
            summaries,
            ...(header === undefined ? {} : { header }),
          };
        }
        if (chunks !== undefined) {
          const pages = Math.ceil(chunks.byteLength / chunkBytes);
          yield* Effect.forEach(
            chunkBatches(pages),
            (indices) =>
              stage(
                indices.map((index) => ({
                  key: part(revision, "chunk", index),
                  value: Base64.encode(
                    chunks.subarray(index * chunkBytes, (index + 1) * chunkBytes),
                  ),
                })),
              ),
            { concurrency: flushConcurrency, discard: true },
          );
          return {
            ...publication,
            pages,
            summaries: 0,
            ...(header === undefined ? {} : { header }),
          };
        }
        let pages = 0;
        let page: JsonObject[] = [];
        let pageBytes = 0;
        let summaries = 0;
        let summary: JsonObject[] = [];
        let summaryBytes = 0;
        let batch: Part[] = [];
        let batchBytes = 0;
        let flushes = 0;
        const writing: Fiber.Fiber<void, unknown>[] = [];
        const flush = () =>
          Effect.suspend(() => {
            const entries = batch;
            const bytes = batchBytes;
            batch = [];
            batchBytes = 0;
            if (!entries.length) return Effect.void;
            const write = stage(entries).pipe(
              Effect.withSpan("app.cache.flush", {
                attributes: {
                  "cache.flush.index": flushes++,
                  "cache.flush.entries": entries.length,
                  "cache.flush.bytes": bytes,
                },
              }),
            );
            return Effect.gen(function* () {
              const oldest = writing.length >= flushConcurrency ? writing.shift() : undefined;
              if (oldest !== undefined) yield* Fiber.join(oldest);
              writing.push(yield* Effect.forkScoped(write));
            });
          });
        const append = (entry: Part) =>
          Effect.gen(function* () {
            const bytes = new TextEncoder().encode(JSON.stringify(entry)).byteLength;
            if (batch.length && (batch.length >= 64 || batchBytes + bytes > 4_000_000))
              yield* flush();
            batch.push(entry);
            batchBytes += bytes;
          });
        const pageOut = () =>
          Effect.gen(function* () {
            if (!page.length) return;
            yield* append({ key: part(revision, "page", pages++), value: page });
            page = [];
            pageBytes = 0;
          });
        const summaryOut = () =>
          Effect.gen(function* () {
            if (!summary.length) return;
            yield* append({ key: part(revision, "summary", summaries++), value: summary });
            summary = [];
            summaryBytes = 0;
          });
        const json = (value: unknown) =>
          Schema.decodeUnknownEffect(Schema.fromJsonString(JsonObject))(JSON.stringify(value));
        for (const tool of tools) {
          const value = yield* json(tool);
          const bytes = new TextEncoder().encode(JSON.stringify(value)).byteLength;
          if (page.length && (page.length >= 64 || pageBytes + bytes > 500_000)) yield* pageOut();
          yield* append({ key: part(revision, "tool", tool.name), value });
          page.push(value);
          pageBytes += bytes;
          const brief = yield* json(options.summary.of(tool));
          const briefBytes = new TextEncoder().encode(JSON.stringify(brief)).byteLength;
          if (summary.length && summaryBytes + briefBytes > 500_000) yield* summaryOut();
          summary.push(brief);
          summaryBytes += briefBytes;
        }
        yield* pageOut();
        yield* summaryOut();
        yield* flush();
        for (const fiber of writing) yield* Fiber.join(fiber);
        return {
          ...publication,
          pages,
          summaries,
          ...(header === undefined ? {} : { header: yield* json(header) }),
        };
      }).pipe(Effect.scoped);
    const getOptions = {
      key,
      schema: schema(Manifest),
      freshFor,
      staleFor,
      ...(options.stale === undefined ? {} : { stale: options.stale }),
      load: toPromise(refresh, (context: CacheLoadContext) => context.signal),
    };
    let reading: Deferred.Deferred<Manifest, unknown> | undefined;
    /**
     * The manifest, and the stored value of the part of the tool `tool` names when it was read in
     * the same round trip: `part` is set only when the manifest's revision is the one the part was
     * read under, and holds `undefined` when that revision has no such tool. The part is not
     * decoded here, so a part read under another revision is never decoded at all.
     */
    const read = (tool?: string) =>
      Effect.suspend(
        (): Effect.Effect<{ manifest: Manifest; part?: { readonly value: unknown } }, unknown> => {
          if (cache === undefined) return Effect.fail(new CacheError({ reason: "unavailable" }));
          const shared = reading;
          if (shared !== undefined)
            return Deferred.await(shared).pipe(Effect.map((manifest) => ({ manifest })));
          const deferred = Deferred.makeUnsafe<Manifest, unknown>();
          reading = deferred;
          const together = Object.hasOwn(cache, getWithReads) ? cache[getWithReads] : undefined;
          let hinted: string | undefined;
          let partRequested = false;
          let extraCount = 0;
          const fetched =
            together === undefined
              ? fromPromise(
                  method(cache, "get"),
                  "cache",
                )(getOptions).pipe(Effect.map((manifest) => ({ manifest })))
              : fromPromise(method({ together }, "together"), "cache")(getOptions, (stored) => {
                  hinted = tool === undefined ? undefined : seenRevisions.get(stored);
                  const partKey =
                    hinted === undefined || tool === undefined ? [] : [part(hinted, "tool", tool)];
                  partRequested = partKey.length > 0;
                  const extras = tool === undefined ? [] : (options.extraReads?.() ?? []);
                  extraCount = extras.length;
                  return [...partKey, ...extras];
                }).pipe(
                  Effect.map(({ value: manifest, key: stored, reads }) => {
                    seen(stored, manifest.revision);
                    if (extraCount > 0 && reads !== undefined) {
                      const offset = partRequested ? 1 : 0;
                      options.onExtraReads?.(reads.slice(offset, offset + extraCount));
                    }
                    return manifest.revision === hinted && partRequested && reads !== undefined
                      ? { manifest, part: { value: reads[0] } }
                      : { manifest };
                  }),
                );
          return fetched.pipe(
            Effect.onExit((exit) =>
              Effect.sync(() => {
                if (reading === deferred) reading = undefined;
              }).pipe(
                Effect.andThen(
                  Deferred.done(
                    deferred,
                    Exit.map(exit, ({ manifest }) => manifest),
                  ),
                ),
              ),
            ),
          );
        },
      );
    const current = () => read().pipe(Effect.map(({ manifest }) => manifest));
    if (options.revalidate) {
      if (cache === undefined) yield* local;
      else yield* fromPromise(method(cache, "revalidate"), "cache")(getOptions);
    }
    const readParts = <B>(
      cache: AppCache,
      manifest: Manifest,
      lookup: (revision: Manifest) => Effect.Effect<B | undefined, unknown>,
    ) =>
      Effect.gen(function* () {
        let selected = manifest;
        while (true) {
          const value = yield* lookup(selected);
          if (value !== undefined) return value;
          const latest = yield* published(cache);
          if (latest === undefined || latest.revision === selected.revision) return undefined;
          selected = latest;
        }
      });
    /**
     * Read parts of the current revision. An item catalog with a missing or damaged part is
     * dropped and loaded once more; every other catalog fails.
     */
    const readCurrent = <B>(
      cache: AppCache,
      lookup: (revision: Manifest) => Effect.Effect<B | undefined, unknown>,
    ) =>
      Effect.gen(function* () {
        const found = yield* readParts(cache, yield* current(), lookup);
        if (found !== undefined || !items) return yield* requireParts(found);
        const broken = yield* published(cache);
        if (broken !== undefined) {
          yield* evict(cache, broken);
          yield* fromPromise(method(cache, "invalidate"), "cache")(key);
        }
        return yield* requireParts(yield* readParts(cache, yield* current(), lookup));
      });
    const metadata = () =>
      Effect.gen(function* () {
        if (cache === undefined) return (yield* local).tools;
        return yield* readCurrent(cache, (manifest) => storedTools(cache, manifest));
      });

    return {
      list: metadata,
      /** Every item of an item catalog by its summary, reading only the index. */
      entries: (cache: AppCache): Effect.Effect<readonly CatalogEntry<A, S>[], unknown> =>
        readCurrent(cache, (manifest) =>
          storedIndex(cache, manifest).pipe(
            Effect.map((index) =>
              index?.map((item) => ({
                summary: item.summary,
                digest: item.digest,
                load: (from: AppCache) =>
                  storedItems(from, manifest, [item]).pipe(Effect.map((found) => found?.[0])),
              })),
            ),
          ),
        ),
      /** The record stored with the current revision, if the source supplied one. */
      header: (): Effect.Effect<JsonObject | undefined, unknown> =>
        cache === undefined
          ? local.pipe(Effect.map(({ header }) => header))
          : current().pipe(Effect.map((manifest) => manifest.header)),
      summaries: () =>
        Effect.gen(function* () {
          if (cache === undefined || options.chunked)
            return (yield* metadata()).map((tool) => options.summary.of(tool));
          return yield* readParts(cache, yield* current(), (manifest) =>
            pages(cache, manifest.revision, "summary", manifest.summaries, options.summary.schema),
          ).pipe(Effect.flatMap(requireParts));
        }),
      resolve: (name: string) =>
        cache === undefined || options.chunked
          ? metadata().pipe(Effect.map((tools) => tools.find((tool) => tool.name === name)))
          : read(name).pipe(
              Effect.flatMap(({ manifest, part: found }) => {
                const separately = readParts(cache, manifest, ({ revision }) =>
                  fromPromise(method(cache, "read"), "cache")(
                    part(revision, "tool", name),
                    schema(options.schema),
                  ),
                );
                if (found === undefined) return separately;
                if (found.value === undefined) return Effect.succeed(undefined);
                return Schema.decodeUnknownEffect(options.schema)(found.value).pipe(
                  Effect.catch(() => separately),
                );
              }),
            ),
    };
  });
