import { withKeepAlive } from "@executor-js/mcp";
import { Effect } from "effect";
import { HttpServerRequest, type HttpServerResponse } from "effect/http";

const gatewayHeader = "x-executor-gateway-keeps-alive";

export const gatewayKeepsAlive = { [gatewayHeader]: "1" } as const;

export const keepAliveUnlessGatewayDoes = <E, R>(
  answered: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const response = yield* answered;
    return request.headers[gatewayHeader] === gatewayKeepsAlive[gatewayHeader]
      ? response
      : withKeepAlive(response);
  });
