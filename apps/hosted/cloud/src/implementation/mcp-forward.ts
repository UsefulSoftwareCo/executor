import { Cause, Effect, Option, Schema, Stream } from "effect";
import { HttpBody, HttpServerRequest, HttpServerResponse } from "effect/http";
import type { HttpServerError } from "effect/http/HttpServerError";
import { mcpRequestAttributes, parseMcpBody } from "./mcp-request-method.ts";
import { type RootsNotice, rootsNotice } from "./mcp-roots-changed.ts";
import { providerFailureCode } from "./provider-failure.ts";

export const refuseTooDeep = <E, R>(
  forward: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  forward.pipe(
    Effect.catchCause((cause) => {
      const error = Cause.squash(cause);
      if (
        Cause.hasInterrupts(cause) ||
        !(error instanceof Error) ||
        !error.message.startsWith("Subrequest depth limit exceeded.")
      )
        return Effect.failCause(cause);
      return Effect.annotateCurrentSpan("executor.mcp.refused", "subrequest-depth").pipe(
        Effect.as(
          HttpServerResponse.jsonUnsafe(
            {
              jsonrpc: "2.0",
              id: null,
              error: {
                code: -32000,
                message:
                  "Subrequest depth limit exceeded: this request reached Executor after passing through Cloudflare Workers too many times, so Cloudflare refused Executor's next step. The Worker or Durable Object that called Executor is nested too deeply, often because it calls itself or other Workers recursively. Call Executor from a shallower point in that chain",
              },
            },
            { status: 508, headers: { "cache-control": "no-store" } },
          ),
        ),
      );
    }),
  );

const RpcMessage = Schema.Struct({
  id: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
});
const Requests = Schema.Union([RpcMessage, Schema.Array(RpcMessage)]);

type Restart = "memory" | "update";
const restartedHeader = "x-executor-session-restarted";
const lost =
  "so its response was lost. The request, or tool calls it made, may have finished, so check current state before running the same work again";
const restartMessages: Record<Restart, string> = {
  memory: `Executor's MCP session ran out of memory and restarted while answering this request, ${lost}. Large results are the usual cause, and requests running at the same time share the memory. Return less, such as selected fields, a count or one page, and run large calls one at a time.`,
  update: `Executor was updated and this MCP session restarted while answering this request, ${lost}. Nothing in the request caused this.`,
};
const busyMessage =
  "Executor's MCP session had too many requests waiting at once, so this one was refused before it started. Nothing was done. Wait a few seconds, then try again, and send fewer requests at the same time.";
const refusals = { memory: "memory-limit", update: "session-updated" } as const;

const restartOf = (cause: Cause.Cause<unknown>): Restart | undefined => {
  if (Cause.hasInterruptsOnly(cause)) return undefined;
  const error = Cause.squash(cause);
  if (providerFailureCode(error) === "memory_limit") return "memory";
  return error instanceof Error && error.message.includes("reset because its code was updated")
    ? "update"
    : undefined;
};

const overloaded = (cause: Cause.Cause<unknown>) => {
  if (Cause.hasInterruptsOnly(cause)) return false;
  const error = Cause.squash(cause);
  return error instanceof Error && error.message.startsWith("Durable Object is overloaded.");
};

export const labelRestart = <E, R>(
  answered: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  answered.pipe(
    Effect.catchCause((cause) => {
      const restart = restartOf(cause);
      if (overloaded(cause)) return Effect.succeed(HttpServerResponse.empty({ status: 500 }));
      return restart === undefined
        ? Effect.failCause(cause)
        : Effect.succeed(
            HttpServerResponse.empty({ status: 500, headers: { [restartedHeader]: restart } }),
          );
    }),
  );

interface RequestIds {
  readonly batch: boolean;
  readonly ids: ReadonlyArray<string | number>;
}

const requestIds = (message: Option.Option<unknown>): RequestIds =>
  Option.match(Option.flatMap(message, Schema.decodeUnknownOption(Requests)), {
    onNone: () => ({ batch: false, ids: [] }),
    onSome: (requests) => ({
      batch: Array.isArray(requests),
      ids: (Array.isArray(requests) ? requests : [requests]).flatMap(({ id }) =>
        id === undefined ? [] : [id],
      ),
    }),
  });

const errorAnswer = ({ batch, ids }: RequestIds, message: string) => {
  const errors = ids.map((id) => ({
    jsonrpc: "2.0",
    id,
    error: { code: -32603, message },
  }));
  return { errors, json: batch ? errors : errors[0] };
};
const isRestart = Schema.is(Schema.Literals(["memory", "update"]));

export const answerRestart =
  (requests: RequestIds) =>
  <E, R>(forward: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) => {
    const answerWith = (refused: string, message: string) =>
      Effect.annotateCurrentSpan("executor.mcp.refused", refused).pipe(
        Effect.as(
          HttpServerResponse.jsonUnsafe(errorAnswer(requests, message).json, {
            headers: { "cache-control": "no-store" },
          }),
        ),
      );
    const answer = (restart: Restart) => answerWith(refusals[restart], restartMessages[restart]);
    return forward.pipe(
      Effect.catchCause((cause) => {
        const restart = restartOf(cause);
        if (requests.ids.length > 0 && overloaded(cause))
          return answerWith("session-overloaded", busyMessage);
        return restart === undefined || requests.ids.length === 0
          ? Effect.failCause(cause)
          : answer(restart);
      }),
      Effect.flatMap((received) => {
        const restart = received.headers[restartedHeader];
        const response =
          restart === undefined
            ? received
            : HttpServerResponse.removeHeader(received, restartedHeader);
        if (requests.ids.length === 0) return Effect.succeed(response);
        if (isRestart(restart)) return answer(restart);
        const body = response.body;
        if (!(body instanceof HttpBody.Stream) || !body.contentType.startsWith("text/event-stream"))
          return Effect.succeed(response);
        let tail = [10, 10];
        return Effect.succeed(
          HttpServerResponse.setBody(
            response,
            HttpBody.stream(
              body.stream.pipe(
                Stream.tap((chunk) =>
                  Effect.sync(() => {
                    tail = [...tail, ...chunk.subarray(-2)].slice(-2);
                  }),
                ),
                Stream.catchCause((cause) => {
                  const restarted = restartOf(cause);
                  if (restarted === undefined) return Stream.failCause(cause);
                  const events = new TextEncoder().encode(
                    errorAnswer(requests, restartMessages[restarted])
                      .errors.map((error) => `data: ${JSON.stringify(error)}\n\n`)
                      .join(""),
                  );
                  return Stream.make(
                    tail[0] === 10 && tail[1] === 10 ? events : new Uint8Array([10, 10, ...events]),
                  );
                }),
              ),
              body.contentType,
            ),
          ),
        );
      }),
    );
  };

const Initialize = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  method: Schema.Literal("initialize"),
  id: Schema.Union([Schema.String, Schema.Number]),
});

export interface McpRequestBody {
  readonly text: string | undefined;
  readonly attributes: Record<string, string>;
  readonly requests: RequestIds;
  readonly initialize: boolean;
  readonly rootsNotice: RootsNotice | undefined;
}

const describeBody = (text: string | undefined): McpRequestBody => {
  const message = parseMcpBody(text);
  return {
    text,
    attributes: mcpRequestAttributes(message),
    requests: requestIds(message),
    initialize: Option.exists(message, Schema.is(Initialize)),
    rootsNotice: rootsNotice(message),
  };
};

export const readMcpRequestBody = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.method !== "POST") return describeBody(undefined);
  const text = yield* HttpServerRequest.toWeb(request).pipe(
    Effect.flatMap((web) => Effect.tryPromise(() => web.text())),
    Effect.option,
    Effect.map(Option.getOrUndefined),
  );
  return describeBody(text);
});

const inactiveObject =
  "Connection closed: this Durable Object instance is no longer active. Reconnect or retry the request.";

export const forwardMcpRequest = (
  request: HttpServerRequest.HttpServerRequest,
  body: McpRequestBody,
  forward: (
    request: HttpServerRequest.HttpServerRequest,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, HttpServerError>,
) =>
  Effect.gen(function* () {
    const text = body.text;
    if (request.method !== "POST" || text === undefined) return yield* forward(request);
    const web = yield* HttpServerRequest.toWeb(request);
    const attempt = Effect.suspend(() =>
      forward(
        HttpServerRequest.fromWeb(
          new Request(web.url, {
            method: "POST",
            headers: request.headers,
            body: text,
            signal: web.signal,
          }),
        ),
      ),
    );
    if (
      request.headers["mcp-session-id"] !== undefined ||
      !/^\/(?:org\/[^/]+\/)?mcp$/.test(new URL(request.url, "https://mcp.internal").pathname) ||
      !body.initialize
    )
      return yield* attempt;
    return yield* attempt.pipe(
      Effect.catchCause((cause) => {
        const error = Cause.squash(cause);
        if (
          Cause.hasInterrupts(cause) ||
          !(error instanceof Error) ||
          error.message !== inactiveObject
        )
          return Effect.failCause(cause);
        return Effect.logWarning(
          "MCP initialization reconnecting after inactive Durable Object",
        ).pipe(Effect.andThen(attempt));
      }),
    );
  });
