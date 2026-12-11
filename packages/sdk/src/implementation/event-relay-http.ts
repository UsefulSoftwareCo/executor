import { ByteSize, Effect, Result, Schema } from "effect";
import {
  HttpIncomingMessage,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import type { Executor } from "../contracts/executor.ts";

export const EVENT_RELAY_PATH = "/api/events/relay" as const;

export const eventRelayUrl = (origin: string, subscription: string) =>
  new URL(`${EVENT_RELAY_PATH}/${subscription}`, origin).toString();

const RelayParams = Schema.Struct({ subscriptionId: Schema.String });

const MAX_RELAY_BODY = ByteSize.kibibytes(512);

export const eventRelayCallback = (executor: Executor) =>
  Effect.gen(function* () {
    const { subscriptionId } = yield* HttpRouter.schemaPathParams(RelayParams);
    const incoming = yield* HttpServerRequest.HttpServerRequest;
    if (incoming.method !== "POST") return HttpServerResponse.empty({ status: 405 });
    const read = yield* incoming.text.pipe(
      Effect.provideService(HttpIncomingMessage.MaxBodySize, MAX_RELAY_BODY),
      Effect.result,
    );
    if (Result.isFailure(read)) return HttpServerResponse.empty({ status: 413 });
    const answer = yield* executor.events
      .relay({ subscription: subscriptionId, headers: incoming.headers, body: read.success })
      .pipe(Effect.result);
    if (Result.isFailure(answer)) {
      const failure = answer.failure;
      if (failure._tag !== "EventRelayRefused") return yield* Effect.fail(failure);
      return HttpServerResponse.empty({ status: failure.reason === "body" ? 400 : 401 });
    }
    return answer.success.kind === "verification"
      ? yield* HttpServerResponse.json({ challenge: answer.success.challenge })
      : HttpServerResponse.empty({ status: 202 });
  });
