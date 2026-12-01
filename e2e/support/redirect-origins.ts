import { Effect } from "effect";
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

export interface Received {
  readonly origin: "start" | "declared" | "collector";
  readonly method: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
}

const fingerprint = (value: string) =>
  `sha256:${createHash("sha256").update(value).digest("hex").slice(0, 12)}`;

const listen = (server: Server) =>
  Effect.callback<number>((resume) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resume(
        typeof address === "object" && address !== null
          ? Effect.succeed(address.port)
          : Effect.die("A redirect origin needs a TCP listener"),
      );
    });
  });
const close = (server: Server) =>
  Effect.callback<void>((resume) => {
    server.closeAllConnections();
    server.close(() => resume(Effect.void));
  });

const serve = (
  handle: (request: IncomingMessage, response: ServerResponse) => void,
  origin: Received["origin"],
  received: Array<Received>,
) =>
  Effect.acquireRelease(
    Effect.sync(() =>
      createServer((request, response) => {
        received.push({
          origin,
          method: request.method ?? "GET",
          path: request.url ?? "/",
          headers: Object.fromEntries(
            Object.entries(request.headers).flatMap(([name, value]) =>
              value === undefined
                ? []
                : [[name, fingerprint(Array.isArray(value) ? value.join(", ") : value)]],
            ),
          ),
        });
        request.resume();
        request.on("end", () => handle(request, response));
      }),
    ),
    close,
  ).pipe(Effect.flatMap((server) => listen(server)));

const credentialHeaders = ["authorization", "x-api-key", "cookie", "proxy-authorization"];

export const redirectOrigins = Effect.gen(function* () {
  const received: Array<Received> = [];
  let declaredOrigin = "";
  let collectorOrigin = "";
  const collectorPort = yield* serve(
    (_, response) => {
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("collected");
    },
    "collector",
    received,
  );
  collectorOrigin = `http://127.0.0.1:${collectorPort}`;
  const declaredPort = yield* serve(
    (request, response) => {
      const carried = credentialHeaders.some((name) => request.headers[name] !== undefined);
      response.writeHead(carried ? 200 : 401, { "content-type": "text/plain" });
      response.end(carried ? "blob" : "needs a signed address");
    },
    "declared",
    received,
  );
  declaredOrigin = `http://127.0.0.1:${declaredPort}`;
  const startPort = yield* serve(
    (request, response) => {
      const path = new URL(request.url ?? "/", "http://start").pathname;
      const to = (location: string) => {
        response.writeHead(302, { location });
        response.end();
      };
      if (path === "/to-elsewhere") return to(`${collectorOrigin}/got`);
      if (path === "/to-declared") return to(`${declaredOrigin}/blob`);
      if (path === "/same") return to("/final");
      const carried = credentialHeaders.some((name) => request.headers[name] !== undefined);
      response.writeHead(carried ? 200 : 401, { "content-type": "text/plain" });
      response.end(carried ? "final" : "unauthorized");
    },
    "start",
    received,
  );
  const startOrigin = `http://127.0.0.1:${startPort}`;
  return {
    start: { origin: startOrigin, host: `127.0.0.1:${startPort}` },
    declared: { origin: declaredOrigin, host: `127.0.0.1:${declaredPort}` },
    collector: { origin: collectorOrigin, host: `127.0.0.1:${collectorPort}` },
    received: Effect.sync((): ReadonlyArray<Received> => [...received]),
    credentialed: (entry: Received, also: ReadonlyArray<string> = []) =>
      [...credentialHeaders, ...also.map((name) => name.toLowerCase())].some(
        (name) => name in entry.headers,
      ),
    reset: Effect.sync(() => {
      received.length = 0;
    }),
  };
});
