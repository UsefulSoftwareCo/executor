/** An app whose route forgets one `yield*`, beside routes that are right. */
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

const rows = [{ id: 1, text: "First" }];

export const app = Layer.mergeAll(
  HttpRouter.add("GET", "/right", HttpServerResponse.json(rows)),
  HttpRouter.add(
    "GET",
    "/forgotten",
    Effect.gen(function* () {
      yield* Effect.void;
      return HttpServerResponse.json(rows);
    }) as never,
  ),
  HttpRouter.add("GET", "/plain", Effect.succeed(rows) as never),
);

/** The same routes behind middleware that changes every answer. */
const behind = (
  change: (answer: HttpServerResponse.HttpServerResponse) => HttpServerResponse.HttpServerResponse,
) =>
  Layer.merge(
    app,
    HttpRouter.middleware((handled) => Effect.map(handled, change), { global: true }),
  );
export const withHeader = behind(HttpServerResponse.setHeader("x-app", "rows"));
export const withStatus = behind(HttpServerResponse.setStatus(202));
