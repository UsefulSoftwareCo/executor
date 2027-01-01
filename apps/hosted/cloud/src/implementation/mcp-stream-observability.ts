import { Cause, Clock, Effect, Exit, Stream } from "effect";
import { HttpBody, HttpServerRequest, HttpServerResponse } from "effect/http";
import { largeMessageBytes } from "./mcp-request-method.ts";
import { providerFailureCode } from "./provider-failure.ts";

const isolate = { sessionStreams: 0 };

export const openSessionStreams = () => isolate.sessionStreams;

const heldHeader = "x-executor-session-stream";

export const observeMcpStream =
  (phase: "gateway" | "session", method?: string) =>
  (response: HttpServerResponse.HttpServerResponse) =>
    Effect.gen(function* () {
      const body = response.body;
      const held =
        body instanceof HttpBody.Stream &&
        (phase === "session" || response.headers[heldHeader] === "held");
      yield* Effect.annotateCurrentSpan("executor.mcp.response.held", held);
      const forwarded =
        phase === "session"
          ? held
            ? HttpServerResponse.setHeader(response, heldHeader, "held")
            : response
          : HttpServerResponse.removeHeader(response, heldHeader);
      if (!(body instanceof HttpBody.Stream)) return forwarded;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const native = yield* HttpServerRequest.toWeb(request);
      const requestSpan = yield* Effect.currentSpan.pipe(Effect.orDie);
      const opened = yield* Clock.currentTimeMillis;
      let sent = 0;
      return HttpServerResponse.setBody(
        forwarded,
        HttpBody.stream(
          Stream.unwrap(
            Effect.sync(() => {
              if (phase === "session") isolate.sessionStreams += 1;
              return body.stream;
            }),
          ).pipe(
            Stream.map((chunk) => {
              sent += chunk.byteLength;
              return chunk;
            }),
            Stream.onExit((exit) =>
              Clock.currentTimeMillis.pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    if (phase === "session") isolate.sessionStreams -= 1;
                  }),
                ),
                Effect.flatMap((closed) =>
                  Effect.void.pipe(
                    Effect.withSpan("mcp.stream.close", {
                      attributes: {
                        ...(method === undefined ? {} : { "rpc.method": method }),
                        "executor.mcp.stream.phase": phase,
                        "executor.mcp.stream.held": held,
                        "executor.mcp.stream.open_ms": closed - opened,
                        ...(sent < largeMessageBytes ? {} : { "executor.mcp.stream.bytes": sent }),
                        "executor.mcp.stream.outcome": Exit.isSuccess(exit)
                          ? "completed"
                          : Cause.hasInterruptsOnly(exit.cause)
                            ? "interrupted"
                            : "failed",
                        "executor.mcp.stream.request_aborted": native.signal.aborted,
                        ...(Exit.isFailure(exit)
                          ? {
                              "executor.mcp.stream.failure": providerFailureCode(
                                Cause.squash(exit.cause),
                              ),
                            }
                          : {}),
                      },
                    }),
                    Effect.withParentSpan(requestSpan),
                  ),
                ),
              ),
            ),
          ),
          body.contentType,
          body.contentLength,
        ),
      );
    });
