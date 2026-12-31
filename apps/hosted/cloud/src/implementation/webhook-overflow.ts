import { UnreceivedDeliveryAnswer, WebhookCallbackParams } from "@executor-js/sdk/core";
import { ByteSize, Clock, Effect, Option, Schema } from "effect";
import { Base64 } from "effect/encoding";
import {
  HttpIncomingMessage,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import {
  type DeliveryName,
  type DeliveryToSave,
  replayOutcomeHeader,
  type SaveOutcome,
} from "../contracts/webhook-overflow.ts";
import { DeliveryTry, FirstTryRefused, lateDeliveryHeader, sentOnce } from "./webhook-retry.ts";

const sealedBytes = ByteSize.bytes(4_000_000);
const Sealed = Schema.Struct({
  search: Schema.String,
  method: Schema.String,
  headers: Schema.Record(Schema.String, Schema.String),
  body: Schema.String,
});
const leftOut = new Set(["host", "content-length", "cookie"]);
const quiet = { "cache-control": "no-store" };
const savedForLater = HttpServerResponse.text(
  "This app is busy, so Executor saved this delivery and sends it to the app shortly. This answer can't show how the app handles it.",
  { status: 202, headers: quiet },
);
const maybeSaved = HttpServerResponse.text(
  "This app was too busy to take this delivery, and Executor can't tell whether it was saved to be sent later. Check the app before you redeliver this, because it may handle it already.",
  { status: 504, headers: quiet },
);
const unknown = HttpServerResponse.empty({ status: 404 });

export interface WebhookOverflowStorage<RS> {
  readonly seal: (
    subscription: string,
    content: typeof Sealed.Type,
  ) => Effect.Effect<Uint8Array, unknown, RS>;
  readonly open: (subscription: string, sealed: Uint8Array) => Effect.Effect<unknown, unknown, RS>;
  readonly waiting: (delivery: DeliveryName) => Effect.Effect<boolean, unknown, RS>;
  readonly save: (
    delivery: DeliveryToSave,
  ) => Effect.Effect<SaveOutcome, "not-saved" | "unclear", RS>;
}

export const savingOverflow =
  <RS>(storage: WebhookOverflowStorage<RS>) =>
  <E, R, E2, R2>(
    handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
    otherwise: Effect.Effect<HttpServerResponse.HttpServerResponse, E2, R2>,
  ) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      if (!sentOnce(request.headers) || request.headers[lateDeliveryHeader] !== undefined)
        return yield* otherwise;
      const startedAt = yield* Clock.currentTimeMillis;
      const params = yield* Effect.option(HttpRouter.schemaPathParams(WebhookCallbackParams));
      if (Option.isNone(params)) return yield* otherwise;
      const { appId, subscriptionId } = params.value;
      const name: DeliveryName = {
        id: request.headers["x-github-delivery"] ?? "",
        app: appId,
        subscription: subscriptionId,
      };
      if (yield* storage.waiting(name).pipe(Effect.orElseSucceed(() => false))) {
        yield* Effect.annotateCurrentSpan("executor.webhook.overflow", "already-saved");
        return savedForLater;
      }
      let refused = false;
      const first = yield* handler.pipe(
        Effect.provideService(DeliveryTry, "first"),
        Effect.provideService(
          UnreceivedDeliveryAnswer,
          Effect.sync(() => {
            refused = true;
            return unknown;
          }),
        ),
      );
      if (!refused) return first;
      const outcome = yield* Effect.gen(function* () {
        const body = new Uint8Array(yield* request.arrayBuffer);
        const sealed = yield* storage.seal(subscriptionId, {
          search: new URL(request.originalUrl, "http://webhooks.internal").search,
          method: request.method,
          headers: Object.fromEntries(
            Object.entries(request.headers).filter(([name]) => !leftOut.has(name)),
          ),
          body: Base64.encode(body),
        });
        return yield* storage.save({ ...name, sealed });
      }).pipe(Effect.catch((error) => Effect.succeed(error === "unclear" ? error : "not-saved")));
      yield* Effect.annotateCurrentSpan("executor.webhook.overflow", outcome);
      if (outcome === "saved" || outcome === "already-saved") return savedForLater;
      return outcome === "unclear"
        ? maybeSaved
        : yield* otherwise.pipe(Effect.provideService(FirstTryRefused, { startedAt }));
    });

export const replayedDelivery =
  <RS>(storage: Pick<WebhookOverflowStorage<RS>, "open">) =>
  <E, R>(handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
    Effect.gen(function* () {
      const incoming = yield* HttpServerRequest.HttpServerRequest;
      const params = yield* Effect.option(HttpRouter.schemaPathParams(WebhookCallbackParams));
      if (Option.isNone(params)) return unknown;
      const { subscriptionId } = params.value;
      const opened = yield* incoming.arrayBuffer.pipe(
        Effect.provideService(HttpIncomingMessage.MaxBodySize, sealedBytes),
        Effect.flatMap((sealed) => storage.open(subscriptionId, new Uint8Array(sealed))),
        Effect.flatMap(Schema.decodeUnknownEffect(Sealed)),
        Effect.flatMap((content) =>
          Effect.map(Effect.fromResult(Base64.decode(content.body)), (body) => ({
            ...content,
            body,
          })),
        ),
        Effect.option,
      );
      if (Option.isNone(opened)) return unknown;
      const { search, method, headers, body } = opened.value;
      const request = HttpServerRequest.fromWeb(
        new Request(
          new URL(
            `${new URL(incoming.originalUrl, "http://webhooks.internal").pathname}${search}`,
            "http://webhooks.internal",
          ),
          {
            method,
            headers,
            ...(method === "GET" || method === "HEAD" ? {} : { body: Uint8Array.from(body) }),
          },
        ),
      );
      let outcome: "refused" | "ran" = "ran";
      const response = yield* handler.pipe(
        Effect.provideService(HttpServerRequest.HttpServerRequest, request),
        Effect.provideService(DeliveryTry, "replay"),
        Effect.provideService(
          UnreceivedDeliveryAnswer,
          Effect.sync(() => {
            outcome = "refused";
            return HttpServerResponse.empty({ status: 503 });
          }),
        ),
      );
      return HttpServerResponse.empty({
        status: response.status,
        headers: { ...quiet, [replayOutcomeHeader]: outcome },
      });
    });
