import { createServer, type Socket } from "node:net";
import { once } from "node:events";
import { WebSocket, createWebSocketStream } from "ws";
import { Schema } from "effect";

const credential = { username: Schema.String, credential: Schema.String };
const Ticket = Schema.Struct({
  sender: Schema.Struct(credential),
  receiver: Schema.Struct({ ...credential, urls: Schema.String }),
});
export interface TurnEndpoint {
  url: string;
  secret: string;
}
export async function relay(endpoint: TurnEndpoint) {
  const headers = { authorization: "Bearer " + endpoint.secret };
  const response = await fetch(endpoint.url, {
    method: "POST",
    redirect: "error",
    headers,
    signal: AbortSignal.timeout(4000),
  });
  if (!response.ok) throw new Error("TURN service unavailable");
  const ticket = Schema.decodeUnknownSync(Ticket)(await response.json());
  const clients = new Set<Socket>();
  const server = createServer((tcp) => {
    clients.add(tcp);
    const ws = new WebSocket(endpoint.url.replace(/^https:/u, "wss:"), {
      headers,
      perMessageDeflate: false,
      handshakeTimeout: 4000,
      maxPayload: 131072,
    });
    const stream = createWebSocketStream(ws);
    stream.on("error", () => tcp.destroy());
    tcp.on("error", () => stream.destroy());
    tcp.once("close", () => {
      clients.delete(tcp);
      ws.terminate();
    });
    ws.once("close", () => tcp.destroy());
    tcp.pipe(stream).pipe(tcp);
  });
  server.maxConnections = 16;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No TURN listener");
  return {
    sender: { ...ticket.sender, urls: "turn:127.0.0.1:" + address.port + "?transport=tcp" },
    receiver: ticket.receiver,
    close() {
      server.close();
      for (const client of clients) client.destroy();
    },
  };
}
