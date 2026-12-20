import { Clock, Duration, Effect, Schema, Stream } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { Socket } from "effect/socket";
import { allowed, presentedKey, refusal } from "./caller.ts";
import { realtime } from "./realtime.ts";

const Hold = Schema.Struct({
  messages: Schema.Finite,
  everyMs: Schema.Finite,
  idleAt: Schema.optional(Schema.Finite),
  idleMs: Schema.optional(Schema.Finite),
});
type Hold = typeof Hold.Type;

const encoder = new TextEncoder();

export const echoes = (hold: Hold) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const socket = yield* Socket.makeWebSocket(realtime, { openTimeout: "10 seconds" });
      const writer = yield* socket.writer;
      const reader = yield* socket.reader;
      const opened = yield* Clock.currentTimeMillis;
      return Stream.range(0, hold.messages - 1).pipe(
        Stream.mapEffect((index) =>
          Effect.gen(function* () {
            if (index > 0) yield* Effect.sleep(Duration.millis(hold.everyMs));
            if (index === hold.idleAt) yield* Effect.sleep(Duration.millis(hold.idleMs ?? 0));
            yield* writer.write(`ping ${index}`);
            const batch = yield* reader.pull;
            const replies = batch.map((frame) =>
              typeof frame === "string" ? frame : new TextDecoder().decode(frame),
            );
            const heldMs = (yield* Clock.currentTimeMillis) - opened;
            return encoder.encode(`${JSON.stringify({ index, replies, heldMs })}\n`);
          }),
        ),
      );
    }),
  ).pipe(Stream.provide(Socket.layerWebSocketConstructorGlobal));

const holding = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  yield* allowed(presentedKey(request));
  const input = yield* request.json.pipe(Effect.flatMap(Schema.decodeUnknownEffect(Hold)));
  return HttpServerResponse.stream(
    echoes(input).pipe(
      Stream.catch((error) =>
        Stream.make(encoder.encode(`${JSON.stringify({ error: String(error) })}\n`)),
      ),
    ),
    { contentType: "application/x-ndjson" },
  );
}).pipe(
  Effect.catch((error) =>
    Effect.succeed(
      error._tag === "NotAllowed"
        ? refusal(error)
        : HttpServerResponse.jsonUnsafe({ error: String(error) }, { status: 502 }),
    ),
  ),
);

export const WebSocketRoutes = HttpRouter.add("POST", "/v1/realtime-hold", holding);
