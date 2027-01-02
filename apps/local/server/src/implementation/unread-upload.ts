import { IncomingMessage, ServerResponse } from "node:http";
import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";
import { Deferred, Effect, Stream } from "effect";
import { HttpBody, HttpServerRequest, HttpServerResponse } from "effect/http";
import { unreadUploadLimits } from "../contracts/server.ts";

const endedWithinLimits = (upload: IncomingMessage) =>
  Effect.gen(function* () {
    const outcome = yield* Deferred.make<boolean>();
    const settle = (ended: boolean) => Deferred.doneUnsafe(outcome, Effect.succeed(ended));
    const ended = () => settle(true);
    let bytes = 0;
    const count = (chunk: Uint8Array) => {
      bytes += chunk.byteLength;
      if (bytes > Number(unreadUploadLimits.size)) settle(false);
    };
    upload.on("data", count).on("end", ended).on("close", ended);
    if (upload.complete || upload.destroyed) ended();
    upload.resume();
    return yield* Deferred.await(outcome).pipe(
      Effect.timeoutOrElse({
        duration: unreadUploadLimits.time,
        orElse: () => Effect.succeed(false),
      }),
      Effect.ensuring(
        Effect.sync(() => upload.off("data", count).off("end", ended).off("close", ended)),
      ),
    );
  });

// external: Bun closes a connection right after an answer that came before the end of the upload, and a client still sending can lose it.
export const refusedBeforeTheEnd = <E, R>(
  handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  Effect.gen(function* () {
    const response = yield* handler;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const upload = request.source;
    const { body, status } = response;
    if (status !== 413 || (body._tag !== "Uint8Array" && body._tag !== "Empty")) return response;
    if (!(upload instanceof IncomingMessage) || upload.complete) return response;
    const answer = NodeHttpServerRequest.toServerResponse(request);
    if (!(answer instanceof ServerResponse)) return response;
    const dropRest = Stream.fromEffectDrain(
      Effect.gen(function* () {
        answer.flushHeaders();
        if (!(yield* endedWithinLimits(upload))) upload.socket.destroy();
      }),
    );
    return body._tag === "Empty"
      ? HttpServerResponse.setBody(response, HttpBody.stream(dropRest, "", 0)).pipe(
          HttpServerResponse.removeHeader("content-type"),
          HttpServerResponse.setHeader("connection", "close"),
        )
      : HttpServerResponse.setBody(
          response,
          HttpBody.stream(
            Stream.concat(Stream.make(body.body), dropRest),
            body.contentType,
            body.contentLength,
          ),
        ).pipe(HttpServerResponse.setHeader("connection", "close"));
  });
