/**
 * A fixture: a route that writes only after a pause, so a request cut off at its first-response
 * deadline shows whether the handler stopped or wrote anyway.
 */
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { KeyValueStore } from "effect/persistence";

export const app = Layer.mergeAll(
  HttpRouter.add(
    "GET",
    "/slow",
    Effect.gen(function* () {
      yield* Effect.sleep("3 seconds");
      const kv = yield* KeyValueStore.KeyValueStore;
      yield* kv.set("wrote", "yes");
      return HttpServerResponse.text("late");
    }).pipe(Effect.orDie),
  ),
  HttpRouter.add(
    "GET",
    "/wrote",
    Effect.flatMap(KeyValueStore.KeyValueStore, (kv) => kv.get("wrote")).pipe(
      Effect.map((value) => HttpServerResponse.text(value ?? "no")),
      Effect.orDie,
    ),
  ),
);
