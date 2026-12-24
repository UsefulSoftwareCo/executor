import { expect } from "@effect/vitest";
import { makeControlledClock, property, tests } from "@executor-js/lab";
import { Clock, Deferred, Effect, Schema } from "effect";
import { CacheError, cacheLimits, holdLeases, type CacheTransport } from "../src/index.ts";
import declarations from "./hold-leases.verifies.ts";

const key = "a".repeat(64);
const otherKey = "b".repeat(64);
const { leaseMs, renewMs } = cacheLimits;
const Renewal = Schema.Literals(["answered", "failed", "unanswered"]);

tests(declarations, {
  "failed-renewals-keep-the-lease": property(
    { renewals: Schema.Array(Renewal).check(Schema.isMaxLength(12)) },
    ({ renewals }) =>
      Effect.gen(function* () {
        const script: (typeof Renewal.Type)[] = [];
        for (const renewal of renewals)
          script.push(script.length === 0 || script.at(-1) === "answered" ? renewal : "answered");
        const clock = yield* makeControlledClock(0);
        let expiresAt = 0;
        let lapsed = false;
        const renewedAt: number[] = [];
        const otherRenewedAt: number[] = [];
        const store: CacheTransport = (command) =>
          Effect.gen(function* () {
            const now = yield* clock.now;
            switch (command.operation) {
              case "acquire":
                expiresAt = now + leaseMs;
                return { entry: null, lease: "lease" };
              case "claim":
                return "other";
              case "renew": {
                if (command.lease === "other") {
                  otherRenewedAt.push(now);
                  return otherRenewedAt.length <= script.length;
                }
                const renewal = script[renewedAt.length];
                renewedAt.push(now);
                if (now >= expiresAt) {
                  lapsed = true;
                  return false;
                }
                if (renewal === "failed") return yield* new CacheError({ reason: "storage" });
                if (renewal === "unanswered") return yield* Effect.never;
                if (renewal === undefined) return false;
                expiresAt = now + leaseMs;
                return true;
              }
              default:
                return null;
            }
          });
        yield* Effect.gen(function* () {
          const leases = yield* Effect.acquireRelease(holdLeases(store), (leases) => leases.close);
          yield* leases.transport({ operation: "acquire", key, refresh: false });
          yield* leases.transport({ operation: "claim", key: otherKey, version: null });
          yield* clock.advance((script.length + 4) * renewMs);
        }).pipe(Effect.scoped, Effect.provideService(Clock.Clock, clock.clock));

        const ticks = Array.from({ length: script.length + 1 }, (_, i) => (i + 1) * renewMs);
        expect(lapsed).toBe(false);
        expect(renewedAt).toEqual(ticks);
        expect(otherRenewedAt).toEqual(ticks);
      }),
    {
      runs: 30,
      regressions: {
        "one failure": { renewals: ["failed", "answered"] },
        "one timeout": { renewals: ["unanswered", "answered", "answered"] },
      },
    },
  ),
  "late-refusal": property(
    { delay: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: renewMs - 1 })) },
    ({ delay }) =>
      Effect.gen(function* () {
        const clock = yield* makeControlledClock(0);
        const refusal = yield* Deferred.make<boolean>();
        const renewed: string[] = [];
        const released: string[] = [];
        const store: CacheTransport = (command) =>
          Effect.gen(function* () {
            const now = yield* clock.now;
            switch (command.operation) {
              case "acquire":
                return { entry: null, lease: now < leaseMs ? "expired" : "replacement" };
              case "renew":
                renewed.push(command.lease);
                if (command.lease === "replacement") return yield* Effect.never;
                if (now < leaseMs) return yield* new CacheError({ reason: "storage" });
                return yield* Deferred.await(refusal);
              case "release":
                released.push(command.lease);
                return null;
              default:
                return null;
            }
          });
        yield* Effect.gen(function* () {
          const leases = yield* Effect.acquireRelease(holdLeases(store), (leases) => leases.close);
          yield* leases.transport({ operation: "acquire", key, refresh: false });
          yield* clock.advance(leaseMs + delay);
          expect(renewed).toEqual(["expired", "expired", "expired"]);
          yield* leases.transport({ operation: "acquire", key, refresh: false });
          yield* Deferred.succeed(refusal, false);
          yield* clock.advance(renewMs);
        }).pipe(Effect.scoped, Effect.provideService(Clock.Clock, clock.clock));

        yield* clock.advance(renewMs);
        expect(renewed).toEqual(["expired", "expired", "expired", "replacement"]);
        expect(released).toEqual(["replacement"]);
        expect(yield* clock.pending).toEqual([]);
      }),
    { runs: 10 },
  ),
});
