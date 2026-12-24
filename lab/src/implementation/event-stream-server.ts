import { createServer, type Server, type ServerResponse } from "node:http";
import { Deferred, Effect } from "effect";

export interface EventStreamServer {
  readonly url: string;
  readonly send: (event: string) => Effect.Effect<void>;
  readonly end: Effect.Effect<void>;
  readonly closed: Effect.Effect<void>;
}

export const startEventStreamServer = Effect.gen(function* () {
  const opened = yield* Deferred.make<ServerResponse>();
  const closed = yield* Deferred.make<void>();
  const server = yield* Effect.acquireRelease(
    Effect.callback<Server>((resume) => {
      const listening = createServer((_request, response) => {
        response.once("close", () => Effect.runSync(Deferred.succeed(closed, undefined)));
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.flushHeaders();
        Effect.runSync(Deferred.succeed(opened, response));
      });
      listening.listen(0, "127.0.0.1", () => resume(Effect.succeed(listening)));
    }),
    (listening) =>
      Effect.callback<void>((resume) => {
        listening.closeAllConnections();
        listening.close(() => resume(Effect.void));
      }),
  );
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const stream = (use: (response: ServerResponse) => void) =>
    Deferred.await(opened).pipe(Effect.andThen((response) => Effect.sync(() => use(response))));
  return {
    url: `http://127.0.0.1:${port}`,
    send: (event) => stream((response) => response.write(event)),
    end: stream((response) => response.end()),
    closed: Deferred.await(closed),
  } satisfies EventStreamServer;
});
