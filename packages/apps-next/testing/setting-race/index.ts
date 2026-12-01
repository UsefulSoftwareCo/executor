/**
 * A fixture: one request reads a setting that has no value and fails only after a pause, while
 * another request finishes in between. Each must answer for its own reads.
 */
import { Settings } from "apps";
import { Config, Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

export const settings = Settings.declare({ TOKEN: Settings.secret("Service token") });

export const app = Layer.mergeAll(
  HttpRouter.add(
    "GET",
    "/slow",
    Effect.exit(Config.String("TOKEN")).pipe(
      Effect.flatMap((read) => Effect.andThen(Effect.sleep("500 millis"), read)),
      Effect.map((token) => HttpServerResponse.text(token)),
      Effect.orDie,
    ),
  ),
  HttpRouter.add("GET", "/fast", Effect.succeed(HttpServerResponse.text("fast"))),
);
