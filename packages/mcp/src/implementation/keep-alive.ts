import { Effect, Fiber, Option, Stream } from "effect";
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

const eventsOf = (response: HttpServerResponse.HttpServerResponse) => {
  const { body } = response;
  if (body instanceof HttpBody.Stream) return body.stream;
  if (!(body instanceof HttpBody.Uint8Array)) return Stream.empty;
  return isEventStream(response)
    ? Stream.succeed(body.body)
    : Stream.make(dataField, body.body, messageEnd);
};

export const openingWhileQuiet = <E, R>(
  answer: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  Effect.gen(function* () {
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
    const events = Stream.unwrap(Effect.map(Fiber.join(answering), eventsOf));
    return HttpServerResponse.stream(Stream.concat(Stream.succeed(comment), events), {
      contentType: "text/event-stream",
    });
  });
