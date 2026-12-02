import { createServer, type Server } from "node:http";
import type { Socket } from "node:net";
import { Deferred, Effect, Ref } from "effect";

export interface OneRequestExchange {
  readonly path: string;
  readonly connection: number;
  readonly answer: "served" | "reset";
}

export interface OneRequestServer {
  readonly url: string;
  readonly exchanges: Effect.Effect<ReadonlyArray<OneRequestExchange>>;
  readonly arrived: (path: string) => Effect.Effect<void>;
}

export const resetAlways = Symbol.for("@executor-js/lab/ResetAlways");

export type OneRequestRoute = { readonly type: string; readonly body: string } | typeof resetAlways;

export const startOneRequestServer = (routes: Readonly<Record<string, OneRequestRoute>>) =>
  Effect.gen(function* () {
    const exchanges = yield* Ref.make<ReadonlyArray<OneRequestExchange>>([]);
    const arrivals = new Map(
      yield* Effect.forEach(Object.keys(routes), (path) =>
        Deferred.make<void>().pipe(Effect.map((arrival) => [path, arrival] as const)),
      ),
    );
    const connections = new WeakMap<Socket, { readonly id: number; requests: number }>();
    let opened = 0;
    const server = yield* Effect.acquireRelease(
      Effect.callback<Server>((resume) => {
        const listening = createServer((request, response) => {
          const path = new URL(request.url ?? "/", "http://one-request-server").pathname;
          const socket = request.socket;
          const known = connections.get(socket) ?? { id: (opened += 1), requests: 0 };
          known.requests += 1;
          connections.set(socket, known);
          const route = routes[path];
          const answer: OneRequestExchange["answer"] =
            known.requests > 1 || route === undefined || route === resetAlways ? "reset" : "served";
          Effect.runSync(
            Ref.update(exchanges, (all) => [...all, { path, connection: known.id, answer }]),
          );
          const arrival = arrivals.get(path);
          if (arrival !== undefined) Effect.runSync(Deferred.succeed(arrival, undefined));
          if (answer === "reset" || route === undefined || route === resetAlways) {
            socket.resetAndDestroy();
            return;
          }
          response.writeHead(200, {
            "content-type": route.type,
            "access-control-allow-origin": "*",
          });
          response.end(route.body);
        });
        listening.keepAliveTimeout = 0;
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
    return {
      url: `http://127.0.0.1:${port}`,
      exchanges: Ref.get(exchanges),
      arrived: (path) => {
        const arrival = arrivals.get(path);
        return arrival === undefined
          ? Effect.die(`${path} is not a route`)
          : Deferred.await(arrival);
      },
    } satisfies OneRequestServer;
  });
