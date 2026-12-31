import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Option, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const echoServer = `
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request, server) {
    const auth = request.headers.get("authorization");
    if (auth !== null && auth !== "Bearer " + process.argv[1])
      return new Response(null, { status: 401 });
    const challenge = 'Bearer realm="' + "echo".repeat(auth === null ? 1 : 2500) + '"';
    const headers = { "www-authenticate": challenge, "x-upstream": "echo" };
    if (server.upgrade(request, { headers, data: { authenticated: auth !== null } })) return;
    if (new URL(request.url).pathname === "/empty")
      return new Response(null, { status: 204, headers: { "x-upstream": "empty" } });
    return new Response("ordinary response", { status: 202, headers: { "x-upstream": "echo" } });
  },
  websocket: {
    message(socket, message) {
      socket.send((socket.data.authenticated ? "authenticated:" : "") + message);
    },
  },
});
console.log(server.url.origin);
`;

export const startWebSocketEcho = (token: string) =>
  Effect.gen(function* () {
    const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
    const server = yield* processes.spawn(
      ChildProcess.make("bun", ["-e", echoServer, token], { stderr: "inherit" }),
    );
    return yield* server.stdout.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.runHead,
      Effect.map(Option.getOrThrowWith(() => new Error("Echo server exited before listening"))),
    );
  }).pipe(Effect.provide(NodeServices.layer));
