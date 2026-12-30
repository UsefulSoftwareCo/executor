import { ByteSize, Cause, Effect } from "effect";
import {
  HttpIncomingMessage,
  HttpServerError,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

export const requestBodyLimits = {
  default: ByteSize.mebibytes(1),
  auth: ByteSize.mebibytes(1),
  appInput: ByteSize.mebibytes(8),
  source: ByteSize.mebibytes(24),
  toolInput: ByteSize.mebibytes(64),
} as const;

export const isBodyTooLarge = (error: unknown) =>
  HttpServerError.isHttpServerError(error) &&
  error.reason._tag === "RequestParseError" &&
  error.reason.reason === "BodyTooLarge";

export const bodyTooLargeIn = (cause: Cause.Cause<unknown>) =>
  cause.reasons.some((reason) => Cause.isFailReason(reason) && isBodyTooLarge(reason.error));

const diedOfBodyTooLarge = (cause: Cause.Cause<unknown>) =>
  cause.reasons.some((reason) => Cause.isDieReason(reason) && isBodyTooLarge(reason.defect));

export const requestTooLarge = (limit: ByteSize.ByteSize | undefined) =>
  HttpServerResponse.jsonUnsafe(
    {
      _tag: "RequestTooLarge",
      message: `The request body is larger than ${limit === undefined ? "this endpoint accepts" : `${ByteSize.format(limit)}, the most this endpoint accepts`}. Nothing was done. Send less in one request.`,
    },
    { status: 413, headers: { "cache-control": "no-store" } },
  );

export const authRequestTooLarge = () =>
  HttpServerResponse.jsonUnsafe(
    {
      code: "REQUEST_BODY_TOO_LARGE",
      message: `The request body is larger than ${ByteSize.format(requestBodyLimits.auth)}, the most Executor's sign-in and account endpoints accept. Nothing was done.`,
    },
    { status: 413 },
  );

export const mcpRequestTooLarge = () =>
  HttpServerResponse.jsonUnsafe(
    {
      jsonrpc: "2.0",
      id: null,
      error: {
        code: -32600,
        message: `Executor refused this request because its body is larger than ${ByteSize.format(requestBodyLimits.toolInput)}, the most an MCP request to Executor can carry. Nothing was done. Send less in one call, such as smaller arguments, or split the work across several calls`,
      },
    },
    { status: 413, headers: { "cache-control": "no-store" } },
  );

export const answeringTooLarge =
  (limit: ByteSize.ByteSize) =>
  <E, R>(handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
    handler.pipe(
      Effect.catchCause((cause) =>
        diedOfBodyTooLarge(cause)
          ? Effect.succeed(requestTooLarge(limit))
          : bodyTooLargeIn(cause)
            ? Effect.succeed(requestTooLarge(undefined))
            : Effect.failCause(cause),
      ),
    );

export const withRequestBodyLimit =
  (limit: ByteSize.ByteSize) =>
  <E, R>(handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
    answeringTooLarge(limit)(handler).pipe(
      Effect.provideService(HttpIncomingMessage.MaxBodySize, limit),
    );

export const toWebWithin = (limit: ByteSize.ByteSize) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const web = yield* HttpServerRequest.toWeb(request);
    if (web.body === null) return web;
    const body = yield* request.arrayBuffer.pipe(
      Effect.provideService(HttpIncomingMessage.MaxBodySize, limit),
    );
    return new Request(web.url, {
      method: web.method,
      headers: web.headers,
      body,
      redirect: web.redirect,
      signal: web.signal,
    });
  });
