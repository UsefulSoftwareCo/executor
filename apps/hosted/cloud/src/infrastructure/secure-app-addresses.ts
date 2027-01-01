import type { AppUiBaseUrl } from "@executor-js/hosted-server/app-ui";
import { appPrivateHeaders } from "apps/ui/auth";
import { Effect, Option } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

const secureAddress = (requested: string, base: string) => {
  const url = URL.parse(requested);
  if (url === null || url.protocol !== "http:" || !url.hostname.endsWith(`.${base}`))
    return undefined;
  url.protocol = "https:";
  url.port = "";
  return url.href;
};

export const sendPlainHttpToHttps =
  (baseUrl: AppUiBaseUrl | undefined) =>
  <A, E, R>(handler: Effect.Effect<A, E, R>) => {
    if (baseUrl === undefined) return handler;
    const { hostname, protocol } = new URL(baseUrl);
    if (protocol !== "https:") return handler;
    return Effect.flatMap(
      Effect.serviceOption(HttpServerRequest.HttpServerRequest),
      (request): Effect.Effect<A | HttpServerResponse.HttpServerResponse, E, R> => {
        const secure = Option.isSome(request)
          ? secureAddress(request.value.originalUrl, hostname)
          : undefined;
        return secure === undefined
          ? handler
          : Effect.succeed(
              HttpServerResponse.redirect(secure, { status: 308, headers: appPrivateHeaders }),
            );
      },
    );
  };
