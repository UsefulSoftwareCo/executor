import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  makePrefetchSession,
  maxPrefetchKeys,
  type CachePrefetchEntry,
} from "../src/contracts/cache-prefetch.ts";
import declarations from "./cache-prefetch.verifies.ts";

const hexKey = (index: number) => index.toString(16).padStart(64, "0");

const makeEntry = (value: string, freshUntil: number, staleUntil: number) => ({
  value,
  version: `v-${value}`,
  freshUntil,
  staleUntil,
});

const MutatingOp = Schema.Literals(["invalidate", "write", "publish", "release", "renew", "claim"]);

tests(declarations, {
  "multi-key-read-and-acquire-linearizable": property(
    {
      baseNow: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 500 })),
      extraKeys: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8 })),
      mutatingOp: MutatingOp,
    },
    ({ baseNow, extraKeys, mutatingOp }) =>
      Effect.sync(() => {
        const k1 = hexKey(1);
        const k2 = hexKey(2);
        const k3 = hexKey(3);
        const k4 = hexKey(4);
        const freshEnd = baseNow + 500;
        const staleEnd = baseNow + 1500;
        const e1 = makeEntry("one", freshEnd, staleEnd);
        const e2 = makeEntry("two", freshEnd, staleEnd);
        const e3 = makeEntry("three", baseNow + 100, baseNow + 1000);
        const prefetched: CachePrefetchEntry = {
          app: "app_1",
          namespace: "ns_1",
          keys: [k1, k2, k3],
          entries: [e1, e2, e3],
        };

        const session = makePrefetchSession(prefetched, "ns_1");
        expect(session.tryServe({ operation: "read", keys: [k1] }, baseNow)).toEqual([e1]);
        expect(
          session.tryServe({ operation: "acquire", key: k2, refresh: false, reads: [k3] }, baseNow),
        ).toEqual({ entry: e2, lease: null, reads: [e3] });
        expect(session.hintToEmit()).toBeUndefined();

        const staleSession = makePrefetchSession(prefetched, "ns_1");
        expect(
          staleSession.tryServe({ operation: "acquire", key: k3, refresh: false }, baseNow + 200),
        ).toBeUndefined();
        expect(
          staleSession.tryServe({ operation: "read", keys: [k3] }, baseNow + 200),
        ).toBeUndefined();
        expect(staleSession.tryServe({ operation: "read", keys: [k1] }, baseNow + 200)).toEqual([
          e1,
        ]);

        const expiredSession = makePrefetchSession(prefetched, "ns_1");
        expect(
          expiredSession.tryServe({ operation: "read", keys: [k3] }, baseNow + 1000),
        ).toBeUndefined();

        const refreshSession = makePrefetchSession(prefetched, "ns_1");
        expect(
          refreshSession.tryServe({ operation: "acquire", key: k1, refresh: true }, baseNow),
        ).toBeUndefined();
        expect(refreshSession.tryServe({ operation: "read", keys: [k1] }, baseNow)).toBeUndefined();
        expect(refreshSession.tryServe({ operation: "read", keys: [k2] }, baseNow)).toEqual([e2]);

        const mutating =
          mutatingOp === "invalidate"
            ? ({ operation: "invalidate", key: k1 } as const)
            : mutatingOp === "write"
              ? ({ operation: "write", entries: [{ key: k1, entry: e1 }] } as const)
              : mutatingOp === "publish"
                ? ({ operation: "publish", key: k1, lease: "l1", entry: e1 } as const)
                : mutatingOp === "release"
                  ? ({ operation: "release", key: k1, lease: "l1" } as const)
                  : mutatingOp === "renew"
                    ? ({ operation: "renew", key: k1, lease: "l1" } as const)
                    : ({ operation: "claim", key: k1, version: null } as const);
        const mutSession = makePrefetchSession(prefetched, "ns_1");
        expect(mutSession.tryServe(mutating, baseNow)).toBeUndefined();
        expect(mutSession.tryServe({ operation: "read", keys: [k2] }, baseNow)).toBeUndefined();

        const mismatchSession = makePrefetchSession(prefetched, "ns_other");
        expect(
          mismatchSession.tryServe({ operation: "read", keys: [k1] }, baseNow),
        ).toBeUndefined();
        expect(mismatchSession.hintToEmit()).toEqual({ keys: [k1] });

        const capped = makePrefetchSession(undefined, "ns_1");
        const manyKeys = Array.from({ length: maxPrefetchKeys + extraKeys }, (_, i) =>
          hexKey(i + 10),
        );
        expect(capped.tryServe({ operation: "read", keys: manyKeys }, baseNow)).toBeUndefined();
        expect(
          capped.tryServe({ operation: "acquire", key: k4, refresh: false }, baseNow),
        ).toBeUndefined();
        expect(capped.hintToEmit()).toEqual({ keys: manyKeys.slice(0, maxPrefetchKeys) });
      }),
  ),
});
