import { answeringTooLarge, isBodyTooLarge } from "@executor-js/utils/request-body";
import { type ByteSize, Effect } from "effect";
import {
  HttpIncomingMessage,
  HttpServerError,
  HttpServerRequest,
  type HttpServerResponse,
} from "effect/http";

export const declaredLength = (header: string | null | undefined) =>
  typeof header === "string" && /^\d{1,15}$/u.test(header) ? Number(header) : undefined;

const exactLength = (length: number): ReadableWritablePair<Uint8Array, Uint8Array> | undefined => {
  const { FixedLengthStream } = globalThis as {
    readonly FixedLengthStream?: new (
      length: number,
    ) => ReadableWritablePair<Uint8Array, Uint8Array>;
  };
  return FixedLengthStream === undefined ? undefined : new FixedLengthStream(length);
};

// external: workerd reads bodies of a declared length; Effect's reader takes the rest.
const heldToItsLength = (web: Request, limit: ByteSize.ByteSize) => {
  const length = declaredLength(web.headers.get("content-length"));
  if (web.body === null || length === undefined || length > Number(limit)) return undefined;
  const exact = exactLength(length);
  return exact === undefined
    ? undefined
    : new Request(web, { method: web.method, body: web.body.pipeThrough(exact) });
};

const readingWithin =
  (limit: ByteSize.ByteSize) =>
  <A, E, R>(use: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const web = yield* HttpServerRequest.toWeb(request).pipe(Effect.orDie);
      const held = heldToItsLength(web, limit);
      if (held === undefined)
        return yield* use.pipe(Effect.provideService(HttpIncomingMessage.MaxBodySize, limit));
      return yield* use.pipe(
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          HttpServerRequest.fromWeb(held).modify({
            url: request.url,
            headers: request.headers,
            remoteAddress: request.remoteAddress,
            peerAddress: request.peerAddress,
            ...(request.protocol === undefined ? {} : { protocol: request.protocol }),
          }),
        ),
        Effect.provideService(HttpIncomingMessage.MaxBodySize, undefined),
      );
    });

const asThrown = (error: unknown) =>
  HttpServerError.isHttpServerError(error) && !isBodyTooLarge(error)
    ? (error.reason.cause ?? error)
    : error;

export const readTextWithin = (limit: ByteSize.ByteSize) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const held = heldToItsLength(yield* HttpServerRequest.toWeb(request), limit);
    if (held !== undefined)
      return yield* Effect.tryPromise({ try: () => held.text(), catch: (error): unknown => error });
    return yield* request.text.pipe(Effect.provideService(HttpIncomingMessage.MaxBodySize, limit));
  }).pipe(Effect.mapError(asThrown));

export const peekTextWithin = (limit: ByteSize.ByteSize) =>
  Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
    HttpServerRequest.toWeb(request),
  ).pipe(
    Effect.flatMap((web) =>
      readTextWithin(limit).pipe(
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          HttpServerRequest.fromWeb(web.clone()),
        ),
      ),
    ),
  );

export const withRaisedBodyLimit =
  (limit: ByteSize.ByteSize) =>
  <E, R>(handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
    answeringTooLarge(limit)(readingWithin(limit)(handler));
