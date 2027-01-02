import { Cause, Context, Effect, ErrorReporter, Fiber, Option, Stream } from "effect";
import { HttpBody, HttpServerResponse } from "effect/http";

const quiet = "5 seconds";
const encoder = new TextEncoder();
const comment = encoder.encode(": keep-alive\n\n");
const dataField = encoder.encode("data: ");
const messageEnd = encoder.encode("\n\n");
const newline = 10;
const carriageReturn = 13;

const endsMessage = ([before, middle, last]: ReadonlyArray<number>) =>
  last === newline && (middle === newline || (middle === carriageReturn && before === newline));

const isEventStream = (response: HttpServerResponse.HttpServerResponse) =>
  response.headers["content-type"]?.split(";")[0]?.trim() === "text/event-stream";

export const withKeepAlive = (response: HttpServerResponse.HttpServerResponse) => {
  const { body } = response;
  if (!(body instanceof HttpBody.Stream) || !isEventStream(response)) return response;
  let ending = [newline, newline, newline];
  const beats = Stream.tick(quiet).pipe(
    Stream.drop(1),
    Stream.map(() => undefined),
  );
  return HttpServerResponse.setBody(
    response,
    HttpBody.stream(
      Stream.merge(body.stream, beats, { haltStrategy: "left" }).pipe(
        Stream.flatMap((part) => {
          if (part !== undefined) {
            ending = [...ending, ...part.subarray(-3)].slice(-3);
            return Stream.succeed(part);
          }
          return endsMessage(ending) ? Stream.succeed(comment) : Stream.empty;
        }),
      ),
      body.contentType,
    ),
  );
};

const lostAnswer =
  "Executor failed while answering this request, so its result was lost. The request, or tool calls it made, may have finished, so check current state before running the same work again.";

export const ExplainLostAnswer = Context.Reference<
  (cause: Cause.Cause<unknown>) => Effect.Effect<string | undefined>
>("@executor-js/mcp/ExplainLostAnswer", {
  defaultValue: () => () => Effect.succeed(undefined),
});

const errorEvents = (ids: ReadonlyArray<string | number>, message = lostAnswer) =>
  Stream.fromIterable(ids).pipe(
    Stream.map((id) =>
      encoder.encode(
        `data: ${JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32603, message } })}\n\n`,
      ),
    ),
  );

const eventsOf = (
  response: HttpServerResponse.HttpServerResponse,
  ids: ReadonlyArray<string | number>,
) => {
  const { body } = response;
  if (response.status >= 400) return errorEvents(ids);
  const message =
    body instanceof HttpBody.Stream
      ? body.stream
      : body instanceof HttpBody.Uint8Array
        ? Stream.succeed(body.body)
        : undefined;
  if (message === undefined) return errorEvents(ids);
  return isEventStream(response)
    ? message
    : Stream.succeed(dataField).pipe(
        Stream.concat(message),
        Stream.concat(Stream.succeed(messageEnd)),
      );
};

export const openingWhileQuiet = <E, R>(
  answer: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  ids: ReadonlyArray<string | number>,
) =>
  Effect.gen(function* () {
    const explain = yield* ExplainLostAnswer;
    const context = yield* Effect.context<never>();
    const answering = yield* Effect.forkScoped(answer, {
      startImmediately: true,
      uninterruptible: "inherit",
    });
    const answered = yield* Fiber.join(answering).pipe(
      Effect.timeoutOption(quiet),
      Effect.interruptible,
      Effect.onInterrupt(() => Fiber.interrupt(answering)),
    );
    if (Option.isSome(answered)) return answered.value;
    const events = Stream.unwrap(
      Fiber.join(answering).pipe(
        Effect.map((response) => eventsOf(response, ids)),
        Effect.catchCause((cause) =>
          Cause.hasInterrupts(cause)
            ? Effect.failCause(cause)
            : ErrorReporter.report(cause).pipe(
                Effect.andThen(explain(cause)),
                Effect.provideContext(context),
                Effect.map((message) => errorEvents(ids, message)),
              ),
        ),
      ),
    );
    return HttpServerResponse.stream(Stream.concat(Stream.succeed(comment), events), {
      contentType: "text/event-stream",
    });
  });
