import { Effect } from "effect";
import { createServer, type RequestListener } from "node:http";

export const listening = (answer: RequestListener) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const server = createServer(answer);
      await new Promise<void>((open) => server.listen(0, "127.0.0.1", open));
      return server;
    }),
    (server) =>
      Effect.promise(
        () =>
          new Promise<void>((closed) => {
            server.closeAllConnections();
            server.close(() => closed());
          }),
      ),
  ).pipe(
    Effect.map((server) => {
      const address = server.address();
      return `http://127.0.0.1:${typeof address === "object" ? address?.port : 0}`;
    }),
  );
