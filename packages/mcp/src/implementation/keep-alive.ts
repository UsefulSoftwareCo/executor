import { Stream } from "effect";
import { HttpBody, HttpServerResponse } from "effect/http";

const comment = new TextEncoder().encode(": keep-alive\n\n");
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
  const beats = Stream.tick("5 seconds").pipe(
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
