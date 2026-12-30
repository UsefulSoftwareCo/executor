import { Cause, Effect, Stream } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { allowed, presentedKey, refusal } from "./caller.ts";

const fnv1a = (hash: number, chunk: Uint8Array) => {
  let next = hash;
  for (const byte of chunk) next = Math.imul(next ^ byte, 16777619) >>> 0;
  return next;
};

export const BodySizeRoute = HttpRouter.add(
  "POST",
  "/v1/body-size",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    yield* allowed(presentedKey(request));
    const read = yield* Stream.runFold(
      request.stream,
      () => ({ bytes: 0, hash: 2166136261 }),
      (seen, chunk) => ({ bytes: seen.bytes + chunk.length, hash: fnv1a(seen.hash, chunk) }),
    );
    return HttpServerResponse.jsonUnsafe({
      bytes: read.bytes,
      fnv1a: read.hash.toString(16).padStart(8, "0"),
    });
  }).pipe(
    Effect.catchTag("NotAllowed", (error) => Effect.succeed(refusal(error))),
    Effect.catchCause((cause) =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          { error: { message: Cause.pretty(cause).split("\n")[0], type: "app_read_failed" } },
          { status: 500 },
        ),
      ),
    ),
  ),
);
