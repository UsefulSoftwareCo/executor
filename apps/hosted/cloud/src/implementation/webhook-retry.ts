import { RuntimeProtocolFailed } from "@executor-js/sdk/core";
import { Clock, Effect, Predicate, Random, Schema } from "effect";
import { defaultWebhookRetryLimits, type WebhookRetryLimits } from "../contracts/webhook-retry.ts";

// external: Cloudflare also marks "storage operation exceeded timeout which caused object to be reset" as overloaded, and that ends calls that already ran. Only its queue refusals start with this sentence, and `remote` marks an error thrown inside the object.
export const turnedAway = (error: unknown) => {
  if (!Predicate.isTagged(error, "RpcCallError") || !Predicate.hasProperty(error, "cause"))
    return false;
  const { cause } = error;
  return (
    cause instanceof Error &&
    cause.message.startsWith("Durable Object is overloaded.") &&
    Predicate.hasProperty(cause, "overloaded") &&
    cause.overloaded === true &&
    !(Predicate.hasProperty(cause, "remote") && cause.remote === true)
  );
};
export const notStarted = <A, E, R>(call: Effect.Effect<A, E, R>) =>
  call.pipe(
    Effect.catchIf(turnedAway, () =>
      Effect.fail(new RuntimeProtocolFailed({ reason: "overloaded", notSent: true })),
    ),
  );

// external: GitHub never sends a failed delivery again. Other senders do, some after only 3 seconds, and other Git hosts send `x-github-delivery` too.
export const sentOnce = (headers: Readonly<Record<string, string>>) =>
  headers["x-github-delivery"] !== undefined &&
  headers["user-agent"]?.startsWith("GitHub-Hookshot/") === true;

const record = (retry: string, attributes: Record<string, number> = {}) =>
  Effect.annotateCurrentSpan({ "executor.webhook.retry": retry, ...attributes });
const unstarted = (error: unknown): error is RuntimeProtocolFailed =>
  Schema.is(RuntimeProtocolFailed)(error) && error.notSent === true;

export const webhookRetries = (limits: WebhookRetryLimits = defaultWebhookRetryLimits) => {
  // external: Cloudflare stops a request whose sender left without running its finalizers, so a place ends with its wait.
  let waiting: ReadonlyArray<{ readonly until: number; readonly chars: number }> = [];
  const enter = (now: number, until: number, chars: number) => {
    waiting = waiting.filter((other) => other.until > now);
    const held = waiting.reduce((sum, other) => sum + other.chars, 0);
    if (waiting.length >= limits.maxWaiting || held + chars > limits.maxWaitingChars) return false;
    waiting = [...waiting, { until, chars }];
    return true;
  };
  return <A, E, R>(chars: number, attempt: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const started = yield* Clock.currentTimeMillis;
      return yield* attempt.pipe(
        Effect.catchIf(unstarted, (refusal) =>
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            const wait = yield* Random.nextIntBetween(limits.shortestWaitMs, limits.longestWaitMs);
            if (now + wait > started + limits.latestStartMs) {
              yield* record("too-late");
              return yield* Effect.fail(refusal);
            }
            if (!enter(now, now + wait, chars)) {
              yield* record("no-room");
              return yield* Effect.fail(refusal);
            }
            yield* record("waiting", { "executor.webhook.retry.wait_ms": wait });
            yield* Effect.sleep(wait);
            return yield* attempt.pipe(
              Effect.tap(() => record("answered")),
              Effect.tapError((error) => record(unstarted(error) ? "refused" : "failed")),
            );
          }),
        ),
      );
    });
};
