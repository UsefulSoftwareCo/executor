import { PublicRateLimit, type Admission } from "@executor-js/apps-host/portable";
import { Effect, Option, Schema } from "effect";
import { HttpServerRequest } from "effect/http";

export interface RateLimiterBinding {
  readonly limit: (options: { readonly key: string }) => Promise<{ readonly success: boolean }>;
}

export interface PublicRateLimitBindings {
  readonly PUBLIC_REQUESTS: RateLimiterBinding;
}

const isLimiter = (value: unknown): value is RateLimiterBinding =>
  typeof value === "object" &&
  value !== null &&
  "limit" in value &&
  typeof value.limit === "function";

export const PublicRateLimitBindings = Schema.declare(
  (value): value is PublicRateLimitBindings =>
    typeof value === "object" &&
    value !== null &&
    "PUBLIC_REQUESTS" in value &&
    isLimiter(value.PUBLIC_REQUESTS),
);

export const publicRateLimitPeriodSeconds = 60;

export const callerAddressHeader = "cf-connecting-ip";

const isWrite = (method: string) => method !== "GET" && method !== "HEAD";

const addressDigest = (address: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(address))).pipe(
    Effect.map((digest) =>
      Array.from(new Uint8Array(digest).slice(0, 8), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join(""),
    ),
  );

export const cloudPublicRateLimit = (
  bindings: PublicRateLimitBindings,
  admitWrite: (app: string, address: string) => Promise<Admission>,
): PublicRateLimit["Service"] =>
  PublicRateLimit.of({
    admit: (request) =>
      Effect.gen(function* () {
        const write = isWrite(request.method);
        yield* Effect.annotateCurrentSpan({
          "apps_host.public_rate_limit.address_source": callerAddressHeader,
          "apps_host.public_rate_limit.address_known": request.address !== "unknown",
          "apps_host.public_rate_limit.write": write,
          "apps_host.public_rate_limit.address_digest": yield* addressDigest(request.address),
        });
        const requests = yield* Effect.promise(() =>
          bindings.PUBLIC_REQUESTS.limit({ key: `${request.app}:${request.address}` }),
        );
        yield* Effect.annotateCurrentSpan("apps_host.public_rate_limit.requests", requests.success);
        if (!requests.success)
          return { admitted: false, retryAfterSeconds: publicRateLimitPeriodSeconds } as const;
        if (!write) return { admitted: true } as const;
        const writes = yield* Effect.promise(() => admitWrite(request.app, request.address));
        yield* Effect.annotateCurrentSpan("apps_host.public_rate_limit.writes", writes.admitted);
        return writes;
      }).pipe(Effect.withSpan("apps_host.public_rate_limit")),
  });

export const withCallerAddress = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.updateService(effect, HttpServerRequest.HttpServerRequest, (request) =>
    request.modify({
      remoteAddress: Option.fromNullishOr(request.headers[callerAddressHeader]),
    }),
  );
