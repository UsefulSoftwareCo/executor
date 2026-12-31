import { Effect } from "effect";
import { HttpServerRequest, HttpServerRespondable, HttpServerResponse } from "effect/http";

const kindOf = (value: unknown) =>
  value === null || value === undefined
    ? "nothing"
    : Array.isArray(value)
      ? "an array"
      : `a value of type ${typeof value}`;

/** What a route handler gave back when it wasn't a response. The caller reads the same sentence. */
export class RouteAnswerInvalid extends Error implements HttpServerRespondable.Respondable {
  override readonly name = "RouteAnswerInvalid";
  [HttpServerRespondable.symbol]() {
    return Effect.succeed(HttpServerResponse.text(this.message, { status: 500 }));
  }
}

const unrun = `HttpServerResponse.json gives an Effect: write "return yield* HttpServerResponse.json(value)".`;

const reasonFor = (value: unknown) => {
  if (Effect.isEffect(value)) return `an Effect that nobody ran, not a response. ${unrun}`;
  if (HttpServerResponse.isHttpServerResponse(value))
    return `something that was no response before middleware added a header or a status to it. ${unrun}`;
  return `${kindOf(value)}, not a response. Give back an HttpServerResponse, for example "return yield* HttpServerResponse.json(value)".`;
};

/**
 * Effect's setters, which middleware uses, make a response without a status or a body from any
 * value. Without a status it is served as an empty 200, without a body never.
 */
const isResponse = (value: unknown): value is HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.isHttpServerResponse(value) &&
  typeof value.status === "number" &&
  value.body !== undefined;

/**
 * Effect writes whatever a handler gives back as if it were a response, and a value that is none
 * leaves the caller waiting for ever. Answer 500 with what is wrong instead.
 */
export const answeredWithResponse = <E, R>(
  handled: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  Effect.flatMap(handled, (value: unknown) =>
    isResponse(value)
      ? Effect.succeed(value)
      : Effect.flatMap(HttpServerRequest.HttpServerRequest, ({ method, url }) =>
          Effect.die(
            new RouteAnswerInvalid(
              `The handler of ${method} ${url.replace(/[?#].*$/u, "")} gave back ${reasonFor(value)}`,
            ),
          ),
        ),
  );
