import { expect } from "@effect/vitest";
import { freshConnectionFetch, property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { startEventStreamServer } from "../src/implementation/event-stream-server.ts";
import { httpRecorder } from "../src/implementation/http-recorder.ts";
import declarations from "./http-recorder.verifies.ts";

tests(declarations, {
  "events-pass-as-they-arrive": property(
    {
      events: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 4 })),
    },
    ({ events }) =>
      Effect.forEach([false, true], (leaves) =>
        Effect.gen(function* () {
          const server = yield* startEventStreamServer;
          const recorder = yield* httpRecorder({ recordBodies: () => false });
          yield* recorder.target(server.url);
          const client = new AbortController();
          const answer = yield* Effect.promise(() =>
            freshConnectionFetch(`${recorder.url}/events`, {
              method: "POST",
              body: "{}",
              signal: client.signal,
            }),
          );
          const reader = answer.body?.getReader();
          if (reader === undefined) return yield* Effect.die("the event stream has no body");
          const read = Effect.promise(() => reader.read()).pipe(
            Effect.map(({ done, value }) => (done ? undefined : new TextDecoder().decode(value))),
          );
          for (const event of Array.from({ length: events }, (_, index) => `data: ${index}\n\n`)) {
            yield* server.send(event);
            expect(yield* read).toBe(event);
          }
          if (leaves) client.abort();
          else {
            yield* server.end;
            expect(yield* read).toBeUndefined();
          }
          yield* server.closed;
          expect(yield* recorder.exchanges).toEqual([
            { from: "setup", method: "POST", path: "/events", status: 200 },
          ]);
        }).pipe(Effect.scoped),
      ),
    { runs: 3 },
  ),
});
