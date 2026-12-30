import type { AppUiBaseUrl } from "@executor-js/hosted-server/app-ui";
import { appPrivateHeaders } from "apps/ui/auth";
import { Effect, Option } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

const generatedTestStage = /^e2e-(?=[a-z]*\d)[a-z0-9]{11,13}$/u;

const namesRetiredTestStage = (host: string, base: string) => {
  const hostname = host.toLowerCase().replace(/:\d+$/u, "");
  if (!hostname.endsWith(`.${base}`)) return false;
  return generatedTestStage.test(
    hostname
      .slice(0, -base.length - 1)
      .split(".")
      .at(-1) ?? "",
  );
};

export const refuseRetiredTestAddresses =
  (baseUrl: AppUiBaseUrl | undefined) =>
  <A, E, R>(handler: Effect.Effect<A, E, R>) => {
    if (baseUrl === undefined) return handler;
    const base = new URL(baseUrl).hostname;
    return Effect.flatMap(
      Effect.serviceOption(HttpServerRequest.HttpServerRequest),
      (request): Effect.Effect<A | HttpServerResponse.HttpServerResponse, E, R> =>
        Option.isSome(request) && namesRetiredTestStage(request.value.headers.host ?? "", base)
          ? Effect.succeed(HttpServerResponse.empty({ status: 404, headers: appPrivateHeaders }))
          : handler,
    );
  };
