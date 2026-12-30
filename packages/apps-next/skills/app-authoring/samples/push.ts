// #region push
import { Effect, Schedule, Stream } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

const encoder = new TextEncoder();

// Server-sent events over a plain GET: the page reads them with `new EventSource("/api/events")`,
// which reconnects by itself when a deploy cuts the stream.
export const Events = HttpRouter.add(
  "GET",
  "/api/events",
  Effect.succeed(
    HttpServerResponse.stream(
      Stream.fromSchedule(Schedule.spaced("5 seconds")).pipe(
        Stream.map((tick) => encoder.encode(`data: ${JSON.stringify({ tick })}\n\n`)),
      ),
      { contentType: "text/event-stream", headers: { "cache-control": "no-cache" } },
    ),
  ),
);
// #endregion push
