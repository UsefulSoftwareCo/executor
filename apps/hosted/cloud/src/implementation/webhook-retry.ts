import { RuntimeProtocolFailed } from "@executor-js/sdk/core";
import { Clock, Context, Effect, Predicate, Random, Schema } from "effect";
import { Headers, HttpServerRequest, HttpServerResponse } from "effect/http";
import { UnreceivedDeliveryAnswer } from "@executor-js/sdk/core";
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

interface Place {
  readonly until: number;
  readonly chars: number;
}
// external: Cloudflare stops a request whose sender left without running its finalizers, so a place ends with its time.
export class WaitingRoom {
  #places: ReadonlyArray<Place> = [];

  enter(now: number, place: Place, most: { readonly places: number; readonly chars: number }) {
    this.#places = this.#places.filter((other) => other.until > now);
    const held = this.#places.reduce((sum, other) => sum + other.chars, 0);
    if (this.#places.length >= most.places || held + place.chars > most.chars) return false;
    this.#places = [...this.#places, place];
    return true;
  }

  leave(place: Place) {
    this.#places = this.#places.filter((other) => other !== place);
  }
}
export const deliveriesWaiting = new WaitingRoom();

export const FirstTryRefused = Context.Reference<{ readonly startedAt: number } | undefined>(
  "executor/cloud/FirstTryRefused",
  { defaultValue: () => undefined },
);
const refusedBefore = Effect.fail(
  new RuntimeProtocolFailed({ reason: "overloaded", notSent: true }),
);

export const webhookRetries = (
  limits: WebhookRetryLimits = defaultWebhookRetryLimits,
  room: WaitingRoom = deliveriesWaiting,
) => {
  const most = { places: limits.maxWaiting, chars: limits.maxWaitingChars };
  return <A, E, R>(chars: number, attempt: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const earlier = yield* FirstTryRefused;
      const started = earlier?.startedAt ?? (yield* Clock.currentTimeMillis);
      const first: Effect.Effect<A, E | RuntimeProtocolFailed, R> =
        earlier === undefined ? attempt : refusedBefore;
      return yield* first.pipe(
        Effect.catchIf(unstarted, (refusal) =>
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            const wait = yield* Random.nextIntBetween(limits.shortestWaitMs, limits.longestWaitMs);
            if (now + wait > started + limits.latestStartMs) {
              yield* record("too-late");
              return yield* Effect.fail(refusal);
            }
            if (!room.enter(now, { until: now + wait, chars }, most)) {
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

export type DeliveryTry = "retries" | "first" | "late" | "replay";
export const DeliveryTry = Context.Reference<DeliveryTry>("executor/cloud/DeliveryTry", {
  defaultValue: () => "retries",
});
export const singleTry =
  (kind: Exclude<DeliveryTry, "retries">) =>
  <A, E, R>(attempt: Effect.Effect<A, E, R>) =>
    kind === "first"
      ? attempt
      : attempt.pipe(
          Effect.tap(() => record(`${kind}-answered`)),
          Effect.tapError((error) => record(`${kind}-${unstarted(error) ? "refused" : "failed"}`)),
        );

export const lateDeliveryHeader = "x-executor-late-delivery";
const ownHeaders = new Set(["host", "content-length"]);
const triedLater = HttpServerResponse.text(
  "This app was too busy to take this delivery in time, so Executor sends it to the app once more in a few seconds. This answer can't show whether that works. Check the app before you redeliver this, because it may have handled it already.",
  { status: 504, headers: { "cache-control": "no-store" } },
);

export interface RepeatedRequest {
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: ArrayBuffer;
}
export const lateDeliveries =
  <RS>(
    background: {
      readonly submit: (work: Effect.Effect<void>) => Effect.Effect<void, never, RS>;
      readonly send: (
        url: string,
        request: RepeatedRequest,
      ) => Promise<{ readonly status: number }>;
    },
    limits: WebhookRetryLimits = defaultWebhookRetryLimits,
    room: WaitingRoom = deliveriesWaiting,
  ) =>
  <E, R>(handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const { [lateDeliveryHeader]: late, ...headers } = request.headers;
      if (late !== undefined)
        return yield* handler.pipe(
          Effect.provideService(DeliveryTry, "late"),
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            request.modify({ headers: Headers.fromInput(headers) }),
          ),
        );
      if (!sentOnce(headers)) return yield* handler;
      const refuse = yield* UnreceivedDeliveryAnswer;
      const submitter = yield* Effect.context<RS>();
      const later = Effect.gen(function* () {
        const body = yield* request.arrayBuffer;
        const now = yield* Clock.currentTimeMillis;
        const place = { until: now + limits.lateDeliveryEndsMs, chars: body.byteLength };
        if (!room.enter(now, place, { places: limits.maxLate, chars: limits.maxLateChars }))
          return yield* refuse;
        const wait = yield* Random.nextIntBetween(
          limits.shortestLateWaitMs,
          limits.longestLateWaitMs,
        );
        yield* Effect.annotateCurrentSpan("executor.webhook.late_wait_ms", wait);
        const again: RepeatedRequest = {
          method: request.method,
          headers: {
            ...Object.fromEntries(
              Object.entries(headers).filter(([name]) => !ownHeaders.has(name)),
            ),
            [lateDeliveryHeader]: "1",
          },
          body,
        };
        const leave = Effect.sync(() => room.leave(place));
        yield* background
          .submit(
            Effect.sleep(wait).pipe(
              Effect.andThen(Effect.tryPromise(() => background.send(request.originalUrl, again))),
              Effect.tap(({ status }) =>
                Effect.annotateCurrentSpan("http.response.status_code", status),
              ),
              Effect.tapError(() => record("late-failed")),
              Effect.withSpan("webhook.late_delivery"),
              Effect.ignore,
              Effect.ensuring(leave),
            ),
          )
          .pipe(
            Effect.provide(submitter),
            Effect.onError(() => leave),
          );
        return triedLater;
      }).pipe(
        Effect.uninterruptible,
        Effect.catch(() => refuse),
      );
      return yield* handler.pipe(Effect.provideService(UnreceivedDeliveryAnswer, later));
    });
