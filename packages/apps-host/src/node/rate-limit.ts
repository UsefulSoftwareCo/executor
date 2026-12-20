import { Context, Effect, Layer } from "effect";
import { defaultPublicRateLimits, type PublicRateLimits } from "../contracts/limits.ts";

export const PUBLIC_RATE_LIMITS = defaultPublicRateLimits;

export type { PublicRateLimits };

export interface PublicRequest {
  readonly app: string;
  readonly address: string;
  readonly method: string;
}

export type Admission =
  | { readonly admitted: true }
  | { readonly admitted: false; readonly retryAfterSeconds: number };

export class PublicRateLimit extends Context.Service<
  PublicRateLimit,
  { readonly admit: (request: PublicRequest) => Effect.Effect<Admission> }
>()("@executor-js/apps-host/PublicRateLimit") {}

const admitted: Admission = { admitted: true };

export const noPublicRateLimit = PublicRateLimit.of({ admit: () => Effect.succeed(admitted) });

interface Bucket {
  tokens: number;
  at: number;
}

const isWrite = (method: string) => method !== "GET" && method !== "HEAD";

export const memoryPublicRateLimit = (
  options: {
    readonly limits?: PublicRateLimits | undefined;
    readonly now?: (() => number) | undefined;
  } = {},
): PublicRateLimit["Service"] => {
  const limits = options.limits ?? PUBLIC_RATE_LIMITS;
  const now = options.now ?? Date.now;
  const buckets = new Map<string, { requests: Bucket; writes: Bucket }>();
  const refill = (bucket: Bucket, perMinute: number, at: number) => {
    bucket.tokens = Math.min(perMinute, bucket.tokens + ((at - bucket.at) * perMinute) / 60_000);
    bucket.at = at;
  };
  const wait = (bucket: Bucket, perMinute: number) =>
    Math.max(1, Math.ceil(((1 - bucket.tokens) * 60_000) / perMinute / 1000));
  const forget = (at: number) => {
    for (const [key, entry] of buckets) {
      refill(entry.requests, limits.requestsPerMinute, at);
      refill(entry.writes, limits.writesPerMinute, at);
      if (
        entry.requests.tokens >= limits.requestsPerMinute &&
        entry.writes.tokens >= limits.writesPerMinute
      )
        buckets.delete(key);
    }
  };
  return PublicRateLimit.of({
    admit: (request) =>
      Effect.sync(() => {
        const at = now();
        const key = `${request.app}\u0000${request.address}`;
        let entry = buckets.get(key);
        if (entry === undefined) {
          if (buckets.size >= limits.trackedAddresses) forget(at);
          if (buckets.size >= limits.trackedAddresses)
            return {
              admitted: false,
              retryAfterSeconds: wait({ tokens: 0, at }, limits.requestsPerMinute),
            };
          entry = {
            requests: { tokens: limits.requestsPerMinute, at },
            writes: { tokens: limits.writesPerMinute, at },
          };
          buckets.set(key, entry);
        }
        refill(entry.requests, limits.requestsPerMinute, at);
        refill(entry.writes, limits.writesPerMinute, at);
        if (entry.requests.tokens < 1)
          return {
            admitted: false,
            retryAfterSeconds: wait(entry.requests, limits.requestsPerMinute),
          };
        if (isWrite(request.method) && entry.writes.tokens < 1)
          return { admitted: false, retryAfterSeconds: wait(entry.writes, limits.writesPerMinute) };
        entry.requests.tokens -= 1;
        if (isWrite(request.method)) entry.writes.tokens -= 1;
        return admitted;
      }),
  });
};

export const memoryPublicRateLimitLayer = (limits: PublicRateLimits = PUBLIC_RATE_LIMITS) =>
  Layer.sync(PublicRateLimit, () => memoryPublicRateLimit({ limits }));
