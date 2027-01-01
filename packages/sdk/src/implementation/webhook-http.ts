import { ByteSize, Context, Effect, Result, Schema } from "effect";
import { Base64 } from "effect/encoding";
import {
  HttpIncomingMessage,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { WebhookRequestData, defaultWebhookTransportLimits } from "apps/contracts";
import type { Executor } from "../contracts/executor.ts";
import { WebhookCallbackParams } from "../contracts/webhooks.ts";
import { DeliveryNotReceived } from "./webhooks.ts";

const refused = (app: string, refusal: "body-too-large" | "invalid-response-body") =>
  Effect.annotateCurrentSpan({ "executor.webhook.refusal": refusal, "executor.app.id": app });

export const UnreceivedDeliveryAnswer = Context.Reference<
  Effect.Effect<HttpServerResponse.HttpServerResponse>
>("@executor-js/sdk/UnreceivedDeliveryAnswer", {
  defaultValue: () =>
    Effect.succeed(
      HttpServerResponse.text(
        "This app is getting more deliveries than it can handle right now, so it did not receive this one. Send it again later.",
        { status: 503, headers: { "cache-control": "no-store" } },
      ),
    ),
});

const explainNotReceived = <A, E, R>(delivery: Effect.Effect<A, E, R>) =>
  Effect.suspend(() => {
    let received = true;
    return delivery.pipe(
      Effect.provideService(DeliveryNotReceived, () => {
        received = false;
      }),
      Effect.catchIf(
        () => !received,
        () => Effect.flatten(UnreceivedDeliveryAnswer),
      ),
    );
  });

export const webhookCallback = (executor: {
  readonly webhooks: Pick<Executor["webhooks"], "deliver">;
}) =>
  Effect.gen(function* () {
    const { appId, subscriptionId } = yield* HttpRouter.schemaPathParams(WebhookCallbackParams);
    const incoming = yield* HttpServerRequest.HttpServerRequest;
    const read = yield* incoming.arrayBuffer.pipe(
      Effect.provideService(
        HttpIncomingMessage.MaxBodySize,
        ByteSize.bytes(defaultWebhookTransportLimits.maxBodyBytes),
      ),
      Effect.result,
    );
    if (Result.isFailure(read)) {
      const { reason } = read.failure;
      if (reason._tag !== "RequestParseError" || reason.reason !== "BodyTooLarge")
        return yield* Effect.fail(read.failure);
    }
    const body = Result.isSuccess(read) ? read.success : undefined;
    const announced = incoming.headers["content-length"] ?? "";
    const size =
      body?.byteLength ?? (/^\d{1,15}$/u.test(announced) ? Number(announced) : undefined);
    if (size !== undefined) yield* Effect.annotateCurrentSpan("executor.webhook.body_bytes", size);
    if (body === undefined || body.byteLength > defaultWebhookTransportLimits.maxBodyBytes) {
      yield* refused(appId, "body-too-large");
      return HttpServerResponse.empty({ status: 413 });
    }
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(incoming.headers)) {
      if (value !== undefined && name.toLowerCase() !== "cookie") headers[name] = value;
    }
    const input = yield* Schema.decodeUnknownEffect(WebhookRequestData)({
      url: new URL(incoming.url, "http://webhooks.internal").href,
      method: incoming.method,
      headers,
      body: Base64.encode(new Uint8Array(body)),
    });
    const response = yield* executor.webhooks.deliver({
      app: appId,
      subscription: subscriptionId,
      request: input,
    });
    const bytes = yield* Effect.fromResult(Base64.decode(response.body)).pipe(
      Effect.tapError(() => refused(appId, "invalid-response-body")),
    );
    const providerHeaders: Record<string, string> = {};
    for (const name of [
      "webhook-allowed-origin",
      "webhook-allowed-rate",
      "retry-after",
      "allow",
      "x-hook-secret",
    ]) {
      const value = response.headers[name];
      if (value !== undefined) providerHeaders[name] = value;
    }
    return HttpServerResponse.uint8Array(bytes, {
      status: response.status,
      headers: {
        ...providerHeaders,
        "content-type": response.headers["content-type"] ?? "text/plain; charset=utf-8",
        "content-security-policy": "sandbox; default-src 'none'; frame-ancestors 'none'",
        "x-content-type-options": "nosniff",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
      },
    });
  }).pipe(
    explainNotReceived,
    Effect.catchTags({
      WebhookNotFound: () => Effect.succeed(HttpServerResponse.empty({ status: 404 })),
      WebhookFailed: ({ reason }) =>
        Effect.succeed(HttpServerResponse.empty({ status: reason === "inactive" ? 410 : 503 })),
      SchemaError: () => Effect.succeed(HttpServerResponse.empty({ status: 400 })),
    }),
    Effect.catch(() => Effect.succeed(HttpServerResponse.empty({ status: 503 }))),
  );
