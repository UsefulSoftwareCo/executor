import { Cause, Effect, Option, Result, Schema, Stream } from "effect";
import { HttpBody, HttpServerRequest, HttpServerResponse } from "effect/http";
import type { HttpServerError } from "effect/http/HttpServerError";
import { mcpRequestAttributes, parseMcpBody } from "./mcp-request-method.ts";
import { type RootsNotice, rootsNotice } from "./mcp-roots-changed.ts";
import { providerFailureCode } from "./provider-failure.ts";
import {
  isBodyTooLarge,
  mcpRequestTooLarge as mcpTooLargeAnswer,
  requestBodyLimits,
} from "@executor-js/utils/request-body";
import { readTextWithin } from "./request-body.ts";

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

const messageOf = (error: unknown) => (error instanceof Error ? error.message : "");

type Restart = "memory" | "update" | "interrupted";
const restartedHeader = "x-executor-session-restarted";
const lost =
  "so its response was lost. The request, or tool calls it made, may have finished, so check current state before running the same work again";
const restartMessages: Record<Restart, string> = {
  memory: `Executor's MCP session ran out of memory and restarted while answering this request, ${lost}. Large results are the usual cause, and requests running at the same time share the memory. Return less, such as selected fields, a count or one page, and run large calls one at a time.`,
  update: `Executor was updated and this MCP session restarted while answering this request, ${lost}. Nothing in the request caused this.`,
  interrupted: `The connection to Executor's MCP session was interrupted while it was answering this request, ${lost}.`,
};
const busyMessage =
  "Executor's MCP session had too many requests waiting at once, so this one was refused before it started. Nothing was done. Wait a few seconds, then try again, and send fewer requests at the same time.";
const refusals = {
  memory: "memory-limit",
  update: "session-updated",
  interrupted: "session-interrupted",
} as const;

const inactiveObject =
  "Connection closed: this Durable Object instance is no longer active. Reconnect or retry the request.";

const restartOf = (
  cause: Cause.Cause<unknown>,
  seen: "in the session" | "at the gateway",
): Restart | undefined => {
  if (Cause.hasInterruptsOnly(cause)) return undefined;
  const error = Cause.squash(cause);
  if (providerFailureCode(error) === "memory_limit") return "memory";
  const message = messageOf(error);
  if (message.includes("reset because its code was updated")) return "update";
  // external: the gateway's only connection here is the one to the session. Inside the session the same message can come from its database.
  const lostSession = seen === "at the gateway" && message.startsWith("Network connection lost");
  return lostSession || message === inactiveObject ? "interrupted" : undefined;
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
      const restart = restartOf(cause, "in the session");
      if (overloaded(cause)) return Effect.succeed(HttpServerResponse.empty({ status: 500 }));
      return restart === undefined
        ? Effect.failCause(cause)
        : Effect.succeed(
            HttpServerResponse.empty({ status: 500, headers: { [restartedHeader]: restart } }),
          );
    }),
  );

export const explainLostAnswer = (cause: Cause.Cause<unknown>) => {
  const restart = restartOf(cause, "in the session");
  return restart === undefined
    ? Effect.succeed(undefined)
    : Effect.succeed(restartMessages[restart]).pipe(
        Effect.withSpan("mcp.answer.lost", {
          attributes: { "executor.mcp.refused": refusals[restart] },
        }),
      );
};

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
const isRestart = Schema.is(Schema.Literals(["memory", "update", "interrupted"]));

const newline = 10;
const encoder = new TextEncoder();

// external: Effect writes each message as one `data: ` line in this key order, a batch as one array.
const writtenAnswer =
  /^data: \{"jsonrpc":"2\.0","id":("(?:[^"\\]|\\.)*"|-?\d[\d.eE+-]*),"(?:result|error)":/;
const writtenBatch = 'data: [{"jsonrpc":"2.0",';
const lineStartBytes = 1_024;
// external: a blank line hands an event over, so a cut line would count as an answer when only its line end was missing. No JSON is valid with this behind it.
const cutLine = " [cut off]\n\n";

const readAnswers = ({ ids }: RequestIds) => {
  const answered = new Set<unknown>();
  let line = new Uint8Array(0);
  let ending: ReadonlyArray<number | undefined> = [newline, newline];
  const keep = (part: Uint8Array) => {
    if (line.length < lineStartBytes)
      line = Uint8Array.from([...line, ...part.subarray(0, lineStartBytes - line.length)]);
  };
  const endLine = () => {
    const start = new TextDecoder().decode(line);
    const id = writtenAnswer.exec(start)?.[1];
    if (id !== undefined) answered.add(JSON.parse(id));
    if (start.startsWith(writtenBatch)) for (const each of ids) answered.add(each);
    line = new Uint8Array(0);
  };
  return {
    read: (chunk: Uint8Array) => {
      let from = 0;
      for (let end = chunk.indexOf(newline); end !== -1; end = chunk.indexOf(newline, from)) {
        keep(chunk.subarray(from, end));
        endLine();
        from = end + 1;
      }
      keep(chunk.subarray(from));
      ending = [...ending, ...chunk.subarray(-2)].slice(-2);
    },
    unanswered: () => ids.filter((id) => !answered.has(id)),
    toNextMessage: () => (ending[1] !== newline ? cutLine : ending[0] !== newline ? "\n" : ""),
  };
};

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
        const restart = restartOf(cause, "at the gateway");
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
        const answers = readAnswers(requests);
        return Effect.succeed(
          HttpServerResponse.setBody(
            response,
            HttpBody.stream(
              body.stream.pipe(
                Stream.tap((chunk) => Effect.sync(() => answers.read(chunk))),
                Stream.catchCause((cause) => {
                  const restarted = restartOf(cause, "at the gateway");
                  if (restarted === undefined) return Stream.failCause(cause);
                  const events = errorAnswer(
                    { ...requests, ids: answers.unanswered() },
                    restartMessages[restarted],
                  ).errors.map((error) => `data: ${JSON.stringify(error)}\n\n`);
                  const rest = [answers.toNextMessage(), ...events].join("");
                  return rest === "" ? Stream.empty : Stream.make(encoder.encode(rest));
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
  readonly unread: { readonly error: unknown } | undefined;
  readonly attributes: Record<string, string>;
  readonly requests: RequestIds;
  readonly initialize: boolean;
  readonly rootsNotice: RootsNotice | undefined;
}

export class McpRequestTooLarge extends Schema.TaggedError<McpRequestTooLarge>()(
  "McpRequestTooLarge",
  {},
) {}

export const mcpRequestTooLarge = Effect.annotateCurrentSpan(
  "executor.mcp.refused",
  "body-too-large",
).pipe(Effect.map(mcpTooLargeAnswer));

const describeBody = (
  text: string | undefined,
  unread?: { readonly error: unknown },
): McpRequestBody => {
  const message = parseMcpBody(text);
  return {
    text,
    unread,
    attributes: mcpRequestAttributes(message),
    requests: requestIds(message),
    initialize: Option.exists(message, Schema.is(Initialize)),
    rootsNotice: rootsNotice(message),
  };
};

export const readMcpRequestBody = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.method !== "POST") return describeBody(undefined);
  const read = yield* Effect.result(readTextWithin(requestBodyLimits.toolInput));
  if (Result.isSuccess(read)) return describeBody(read.success);
  if (isBodyTooLarge(read.failure)) return yield* new McpRequestTooLarge();
  return describeBody(undefined, { error: read.failure });
});

export const clientLeftStatus = 499;

const answerClientLeft = (during: "sending" | "waiting") =>
  Effect.annotateCurrentSpan("executor.mcp.client_left", during).pipe(
    Effect.as(HttpServerResponse.empty({ status: clientLeftStatus })),
  );

const namesClientLeft = (error: unknown) =>
  /\bclient (?:has )?disconnected\b/.test(messageOf(error));

// external: workerd fails the read with "Network connection lost." when the client leaves before its body ends, and often does not abort the request. The body has no other source, so the lost connection is the client's. The same message from the session is a failure of ours.
const leftWhileSending = (request: Request, error: unknown) =>
  request.signal.aborted ||
  namesClientLeft(error) ||
  messageOf(error).startsWith("Network connection lost");

// external: Cloudflare marks an error that a Durable Object threw with `remote`, so the session's own failure is told apart from the forward that ended with the client, whatever its message says.
const thrownBySession = Schema.is(Schema.Struct({ remote: Schema.Literal(true) }));

export const forwardMcpRequest = (
  request: HttpServerRequest.HttpServerRequest,
  body: McpRequestBody,
  forward: (
    request: HttpServerRequest.HttpServerRequest,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, HttpServerError>,
) =>
  Effect.gen(function* () {
    const text = body.text;
    const web = yield* HttpServerRequest.toWeb(request);
    if (body.unread !== undefined)
      return leftWhileSending(web, body.unread.error)
        ? yield* answerClientLeft("sending")
        : yield* Effect.die(body.unread.error);
    if (request.method !== "POST" || text === undefined) return yield* forward(request);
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
  }).pipe(
    Effect.catchCause((cause) =>
      HttpServerRequest.toWeb(request).pipe(
        Effect.flatMap((web) => {
          const error = Cause.squash(cause);
          return web.signal.aborted &&
            !Cause.hasInterrupts(cause) &&
            namesClientLeft(error) &&
            !thrownBySession(error)
            ? answerClientLeft("waiting")
            : Effect.failCause(cause);
        }),
      ),
    ),
  );
