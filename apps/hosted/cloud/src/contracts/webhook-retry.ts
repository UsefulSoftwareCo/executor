import { Schema } from "effect";

const positive = Schema.Int.check(Schema.isGreaterThan(0));
export const WebhookRetryLimits = Schema.Struct({
  shortestWaitMs: positive,
  longestWaitMs: positive,
  latestStartMs: positive,
  maxWaiting: positive,
  maxWaitingChars: positive,
  shortestLateWaitMs: positive,
  longestLateWaitMs: positive,
  lateDeliveryEndsMs: positive,
  maxLate: positive,
  maxLateChars: positive,
});
export type WebhookRetryLimits = typeof WebhookRetryLimits.Type;
// external: GitHub gives up after 10 seconds, and Cloudflare turns calls away for about 5 once an object's queue is too old.
export const defaultWebhookRetryLimits = WebhookRetryLimits.make({
  shortestWaitMs: 5_000,
  longestWaitMs: 8_000,
  latestStartMs: 8_000,
  maxWaiting: 128,
  maxWaitingChars: 16_000_000,
  // external: Cloudflare ends work 30 seconds after its answer, so the longest wait still leaves the app 16.
  shortestLateWaitMs: 6_000,
  longestLateWaitMs: 14_000,
  lateDeliveryEndsMs: 30_000,
  maxLate: 64,
  maxLateChars: 8_000_000,
});
