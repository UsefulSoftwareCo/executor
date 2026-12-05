import { CacheEntry, type CacheCommand } from "@executor-js/app-cache/contracts";
import { Context, type Effect, type Fiber, Schema } from "effect";

export const CachePrefetchHint = Schema.Struct({
  key: Schema.String,
  reads: Schema.Array(Schema.String),
});
export type CachePrefetchHint = typeof CachePrefetchHint.Type;

export const CachePrefetchEntry = Schema.Struct({
  app: Schema.String,
  namespace: Schema.String,
  key: Schema.String,
  reads: Schema.Array(Schema.String),
  entry: Schema.NullOr(CacheEntry),
  readEntries: Schema.Array(Schema.NullOr(CacheEntry)),
});
export type CachePrefetchEntry = typeof CachePrefetchEntry.Type;

export interface CachePrefetcherShape {
  readonly prefetch: (
    app: string,
    namespace: string,
    hint: CachePrefetchHint,
  ) => Effect.Effect<CachePrefetchEntry | undefined>;
}

export const CachePrefetcher = Context.Reference<CachePrefetcherShape | undefined>(
  "executor/CachePrefetcher",
  { defaultValue: () => undefined },
);

export interface RememberedCacheHint extends CachePrefetchHint {
  readonly namespace: string;
}

export interface CacheHintBookShape {
  readonly recall: (key: string) => RememberedCacheHint | undefined;
  readonly remember: (key: string, hint: RememberedCacheHint) => void;
}

export const CacheHintBook = Context.Reference<CacheHintBookShape | undefined>(
  "executor/CacheHintBook",
  { defaultValue: () => undefined },
);

export const cacheHintKey = (app: string, accounts: unknown, tool: string) =>
  JSON.stringify([app, accounts ?? null, tool]);

export const makeCacheHintBook = (limit = 256): CacheHintBookShape => {
  const hints = new Map<string, RememberedCacheHint>();
  return {
    recall: (key) => hints.get(key),
    remember: (key, hint) => {
      hints.delete(key);
      hints.set(key, hint);
      while (hints.size > limit) {
        const oldest = hints.keys().next();
        if (oldest.done === true) return;
        hints.delete(oldest.value);
      }
    },
  };
};

export interface CachePrefetchCall {
  readonly prefetch?: CachePrefetchEntry;
  readonly onCacheAcquireHint?: (hint: CachePrefetchHint) => void;
}

export const CachePrefetchCalls = Context.Reference<CachePrefetchCall | undefined>(
  "executor/CachePrefetchCalls",
  { defaultValue: () => undefined },
);

export const InFlightCachePrefetch = Context.Reference<
  Fiber.Fiber<CachePrefetchEntry | undefined> | undefined
>("executor/InFlightCachePrefetch", { defaultValue: () => undefined });

const sameKeys = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) =>
  left.length === right.length && left.every((key, index) => key === right[index]);

export const cacheAcquireHint = (command: CacheCommand): CachePrefetchHint | undefined =>
  command.operation === "acquire" && !command.refresh
    ? { key: command.key, reads: command.reads ?? [] }
    : undefined;

export const prefetchedAcquire = (
  prefetched: CachePrefetchEntry | undefined,
  command: CacheCommand,
  now: number,
) => {
  const hint = cacheAcquireHint(command);
  if (prefetched === undefined || hint === undefined || command.operation !== "acquire")
    return undefined;
  const entry = prefetched.entry;
  if (entry === null || now >= entry.freshUntil) return undefined;
  if (hint.key !== prefetched.key || !sameKeys(hint.reads, prefetched.reads)) return undefined;
  return command.reads === undefined
    ? { entry, lease: null }
    : {
        entry,
        lease: null,
        reads: prefetched.readEntries.map((readEntry) =>
          readEntry !== null && now < readEntry.staleUntil ? readEntry : null,
        ),
      };
};
