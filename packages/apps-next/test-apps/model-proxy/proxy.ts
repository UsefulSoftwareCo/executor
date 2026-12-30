import { Access, Session } from "apps";
import { type Config, Effect, Layer, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { allowed, NotAllowed, presentedKey, refusal } from "./caller.ts";
import { send } from "./rotation.ts";
import { spool } from "./spool.ts";
import { upstream } from "./upstream.ts";

export const access = Access.declare({ public: ["/v1/*"] });

const forward = (
  upstreamPath: string,
  caller: Effect.Effect<
    unknown,
    NotAllowed | Config.ConfigError,
    HttpServerRequest.HttpServerRequest
  >,
) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    yield* caller;
    const spooled = yield* spool(request.stream);
    const { response, key } = yield* send(
      upstreamPath,
      {
        contentType: request.headers["content-type"] ?? "application/json",
        size: spooled.size,
        body: spooled.replay,
        accept: request.headers["accept"],
      },
      upstream,
    );
    return HttpServerResponse.stream(response.stream, {
      status: response.status,
      contentType: response.headers["content-type"] ?? "application/json",
      headers: { "x-proxy-key": key, "x-proxy-request-bytes": String(spooled.size) },
    });
  }).pipe(
    Effect.scoped,
    Effect.catchTag("NotAllowed", (error) => Effect.succeed(refusal(error))),
    Effect.catchTag("AllLimited", (error) =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          { error: { message: error.message, type: "rate_limit_exceeded" } },
          { status: 429, headers: { "retry-after": String(error.retryAfterSeconds) } },
        ),
      ),
    ),
    Effect.orDie,
  );

const pathAfter = (prefix: RegExp) =>
  Effect.map(Effect.service(HttpServerRequest.HttpServerRequest), (request) =>
    Option.fromNullishOr(prefix.exec(new URL(request.url, "http://app").pathname)),
  );

const byKey = Effect.flatMap(Effect.service(HttpServerRequest.HttpServerRequest), (request) =>
  allowed(presentedKey(request)),
);

const signedIn = Session.current.pipe(
  Effect.asVoid,
  Effect.mapError(
    () =>
      new NotAllowed({ reason: "signed out", message: "Sign in to use the proxy from Executor." }),
  ),
);

export const ProxyRoutes = Layer.mergeAll(
  HttpRouter.add("POST", "/chat", forward("/v1/chat/completions", signedIn)),
  HttpRouter.add(
    "POST",
    "/v1/*",
    Effect.flatMap(pathAfter(/^(\/v1\/.+)$/u), (match) =>
      forward(
        Option.getOrElse(
          Option.map(match, (m) => m[1]!),
          () => "/v1/chat/completions",
        ),
        byKey,
      ),
    ),
  ),
);
