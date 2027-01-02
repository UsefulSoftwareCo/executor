import { Deferred, Effect, Fiber, Option, Stream } from "effect";
import { type HttpClient, HttpClientRequest } from "effect/http";
import { TestClock } from "effect/testing";

const refusedWithin = "60 seconds";
const filler = new Uint8Array(64 * 1024).fill(97);

const oneBytePast = (limit: number, head: Uint8Array) => {
  const missing = limit + 1 - head.length;
  const whole = Math.floor(missing / filler.length);
  return [
    head,
    ...Array.from({ length: whole }, () => filler),
    filler.subarray(0, missing - whole * filler.length),
  ].filter((bytes) => bytes.length > 0);
};

// external: workerd closes a connection whose upload it left unread, and the relays in front of it then lose the answer.
export const sendPastLimit = (
  http: HttpClient.HttpClient,
  request: HttpClientRequest.HttpClientRequest,
  body: { readonly limit: number; readonly head?: string; readonly tail?: string },
) =>
  Effect.gen(function* () {
    const encoder = new TextEncoder();
    const holding = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const end = Deferred.succeed(holding, undefined).pipe(
      Effect.andThen(Deferred.await(release)),
      Effect.as(encoder.encode(body.tail ?? "")),
    );
    const upload = Stream.concat(
      Stream.fromIterable(oneBytePast(body.limit, encoder.encode(body.head ?? ""))),
      Stream.fromEffect(end),
    );
    const answering = yield* http
      .execute(
        request.pipe(HttpClientRequest.bodyStream(upload, { contentType: "application/json" })),
      )
      .pipe(
        Effect.flatMap((answer) =>
          Effect.map(answer.text, (text) => ({ status: answer.status, text })),
        ),
        Effect.forkChild,
      );
    yield* Effect.raceFirst(Deferred.await(holding), Fiber.await(answering));
    const early = yield* Fiber.await(answering).pipe(
      Effect.timeoutOption(refusedWithin),
      TestClock.withLive,
    );
    yield* Deferred.succeed(release, undefined);
    return { ...(yield* Fiber.join(answering)), beforeTheEnd: Option.isSome(early) };
  });
