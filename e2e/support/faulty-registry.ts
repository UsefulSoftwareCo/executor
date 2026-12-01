import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Config, Effect } from "effect";

export type RegistryFault = "stall-first" | "not-found";

export const faultyRegistry = (fault: RegistryFault, path: (url: string) => boolean) =>
  Effect.gen(function* () {
    const upstream = (yield* Config.String("E2E_NPM_REGISTRY").pipe(
      Config.withDefault("https://registry.npmjs.org"),
    )).replace(/\/$/, "");
    const asked: Array<string> = [];
    const stalled: Array<ServerResponse> = [];
    let origin = "";
    const answer = (request: IncomingMessage, response: ServerResponse) => {
      const url = request.url ?? "/";
      asked.push(url);
      const hits = asked.filter(path).length;
      if (path(url) && fault === "stall-first" && hits === 1) {
        stalled.push(response);
        return;
      }
      if (path(url) && fault === "not-found") {
        response.writeHead(404, { "content-type": "application/json" });
        response.end('{"error":"Not found"}');
        return;
      }
      fetch(`${upstream}${url}`, {
        headers: { accept: request.headers.accept ?? "application/json" },
      }).then(
        (reply) =>
          reply.arrayBuffer().then((bytes) => {
            const type = reply.headers.get("content-type") ?? "application/octet-stream";
            response.writeHead(reply.status, { "content-type": type });
            response.end(
              type.includes("json")
                ? Buffer.from(Buffer.from(bytes).toString("utf8").replaceAll(upstream, origin))
                : Buffer.from(bytes),
            );
          }),
        () => {
          response.writeHead(502);
          response.end();
        },
      );
    };
    const server = yield* Effect.acquireRelease(
      Effect.callback<ReturnType<typeof createServer>>((resume) => {
        const server = createServer(answer);
        server.listen(0, "127.0.0.1", () => resume(Effect.succeed(server)));
      }),
      (server) =>
        Effect.callback<void>((resume) => {
          for (const response of stalled) response.destroy();
          server.closeAllConnections();
          server.close(() => resume(Effect.void));
        }),
    );
    const address = server.address();
    if (address === null || typeof address === "string")
      return yield* Effect.die("The faulty registry has no port");
    origin = `http://127.0.0.1:${address.port}`;
    return { origin, asked: Effect.sync(() => [...asked]) };
  });
