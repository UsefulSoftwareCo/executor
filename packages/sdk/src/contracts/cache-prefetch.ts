import { type CacheCommand, type CacheEntry } from "@executor-js/app-cache/contracts";
import { Context, type Effect, type Fiber, Schema } from "effect";

export const maxPrefetchKeys = 16;

const Time = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
const TrustedJson = Schema.declare((value: unknown): value is Schema.Json => value !== undefined, {
  toJsonSchema: () => ({}),
});
export const PrefetchedCacheEntry = Schema.Struct({
  value: TrustedJson,
  version: Schema.String,
  freshUntil: Time,
  staleUntil: Time,
});

export const CachePrefetchHint = Schema.Struct({
  keys: Schema.NonEmptyArray(Schema.String),
});
export type CachePrefetchHint = typeof CachePrefetchHint.Type;

export const CachePrefetchEntry = Schema.Struct({
  app: Schema.String,
  namespace: Schema.String,
  keys: Schema.NonEmptyArray(Schema.String),
  entries: Schema.NonEmptyArray(Schema.NullOr(PrefetchedCacheEntry)),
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

export interface CachePrefetchSession {
  readonly tryServe: (command: CacheCommand, now: number) => Schema.Json | undefined;
  readonly hintToEmit: () => CachePrefetchHint | undefined;
}

export const makePrefetchSession = (
  prefetched: CachePrefetchEntry | undefined,
  namespace: string,
): CachePrefetchSession => {
  const matched =
    prefetched !== undefined &&
    prefetched.namespace === namespace &&
    prefetched.keys.length === prefetched.entries.length
      ? prefetched
      : undefined;
  const snapshot = new Map<string, CacheEntry | null>();
  if (matched !== undefined) {
    for (let i = 0; i < matched.keys.length; i++) {
      snapshot.set(matched.keys[i]!, matched.entries[i] ?? null);
    }
  }
  const observed: Array<string> = [];
  const observedSet = new Set<string>();
  const recordKey = (key: string) => {
    if (!observedSet.has(key) && observed.length < maxPrefetchKeys) {
      observedSet.add(key);
      observed.push(key);
    }
  };
  return {
    tryServe: (command, now) => {
      if (command.operation === "read") {
        for (const key of command.keys) recordKey(key);
        if (command.keys.length === 0) return [];
        const entries: Array<CacheEntry | null> = [];
        for (const key of command.keys) {
          if (!snapshot.has(key)) return undefined;
          const entry = snapshot.get(key) ?? null;
          if (entry !== null && now >= entry.staleUntil) {
            snapshot.delete(key);
            return undefined;
          }
          entries.push(entry);
        }
        return entries;
      }
      if (command.operation === "acquire") {
        if (command.refresh) {
          snapshot.delete(command.key);
          return undefined;
        }
        recordKey(command.key);
        if (command.reads !== undefined) {
          for (const key of command.reads) recordKey(key);
        }
        if (!snapshot.has(command.key)) return undefined;
        const entry = snapshot.get(command.key) ?? null;
        if (entry === null || now >= entry.freshUntil) {
          snapshot.delete(command.key);
          return undefined;
        }
        if (command.reads === undefined) {
          const hit: Schema.Json = { entry, lease: null };
          return hit;
        }
        const reads: Array<CacheEntry | null> = [];
        for (const key of command.reads) {
          if (!snapshot.has(key)) {
            snapshot.delete(command.key);
            return undefined;
          }
          const readEntry = snapshot.get(key) ?? null;
          reads.push(readEntry !== null && now < readEntry.staleUntil ? readEntry : null);
        }
        const hit: Schema.Json = { entry, lease: null, reads };
        return hit;
      }
      snapshot.clear();
      return undefined;
    },
    hintToEmit: () => {
      const [first, ...rest] = observed;
      if (first === undefined) return undefined;
      if (matched !== undefined && sameKeys(observed, matched.keys)) return undefined;
      return { keys: [first, ...rest] };
    },
  };
};
