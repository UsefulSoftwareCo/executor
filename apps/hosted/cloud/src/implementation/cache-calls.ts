import type { CacheCommand } from "@executor-js/app-cache/contracts";
import { Effect, Predicate, Random } from "effect";
import { providerFailureCode } from "./provider-failure.ts";

const repeatable: ReadonlySet<CacheCommand["operation"]> = new Set(["read", "acquire"]);
const waitMs = { shortest: 100, longest: 500 };

const dropOf = (error: unknown) => {
  if (!Predicate.isTagged(error, "RpcCallError") || !Predicate.hasProperty(error, "cause"))
    return undefined;
  const { cause } = error;
  const says = (flag: string) => Predicate.hasProperty(cause, flag) && cause[flag] === true;
  return {
    reason: providerFailureCode(cause),
    overloaded: says("overloaded"),
    retryable: says("retryable"),
    remote: says("remote"),
  };
};

export const cacheCalls = <Stub>(open: () => Stub) => {
  let stub = open();
  const send = <A, E, R>(call: (stub: Stub) => Effect.Effect<A, E, R>) =>
    Effect.suspend(() => {
      const used = stub;
      return call(used).pipe(
        Effect.tapError((error) => {
          const drop = dropOf(error);
          if (drop === undefined) return Effect.void;
          // external: after a dropped call Cloudflare fails every later call on the same stub.
          if (stub === used) stub = open();
          return Effect.annotateCurrentSpan({
            "cache.dropped": drop.reason,
            "cache.dropped.overloaded": drop.overloaded,
            "cache.dropped.retryable": drop.retryable,
            "cache.dropped.remote": drop.remote,
          });
        }),
      );
    });
  return {
    current: () => stub,
    reopened: () => (stub = open()),
    send: <A, E, R>(
      operation: CacheCommand["operation"],
      call: (stub: Stub) => Effect.Effect<A, E, R>,
    ) =>
      send(call).pipe(
        Effect.catch((error) => {
          const drop = dropOf(error);
          if (drop === undefined || drop.overloaded || !repeatable.has(operation))
            return Effect.fail(error);
          return Effect.gen(function* () {
            yield* Effect.annotateCurrentSpan("cache.repeated", true);
            yield* Effect.sleep(yield* Random.nextIntBetween(waitMs.shortest, waitMs.longest));
            return yield* send(call);
          });
        }),
      ),
  };
};
