import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { text } from "node:stream/consumers";

export const startSessionServer = async (acknowledgement = "") => {
  const held = new Set<string>();
  const server = createServer(async (request, response) => {
    const body = await text(request);
    if (body.includes("while streaming")) {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write("data: {}\n\n", () => setTimeout(() => request.socket.destroy(), 50));
      return;
    }
    if (body.includes("holds on")) {
      held.add(body);
      response.on("close", () => held.delete(body));
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(acknowledgement);
      return;
    }
    if (body.includes("while quiet")) {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(": keep-alive\n\n", () => {
        if (body.includes("dies")) setTimeout(() => request.socket.destroy(), 50);
      });
      return;
    }
    if (body.includes("dies")) return void request.socket.destroy();
    response.writeHead(200, { "content-type": "application/json" });
    response.end('{"jsonrpc":"2.0","id":7,"result":{}}');
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    held: () => held.size,
    loseConnections: () => server.closeAllConnections(),
    port: (server.address() as AddressInfo).port,
    stop: async () => {
      server.closeAllConnections();
      server.close();
      await once(server, "close");
    },
  };
};
