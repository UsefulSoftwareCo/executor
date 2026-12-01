import { Effect } from "effect";
import WebSocket from "ws";

export interface WebSocketExchange {
  readonly received: ReadonlyArray<string>;
  readonly code: number | null;
  readonly error: string | null;
}

export const websocketExchange = (
  url: string,
  options: {
    readonly ca: string;
    readonly host: string;
    readonly frames: ReadonlyArray<string | Uint8Array>;
  },
) =>
  Effect.callback<WebSocketExchange>((resume) => {
    const received: Array<string> = [];
    let settled = false;
    const settle = (code: number | null, error: string | null) => {
      if (settled) return;
      settled = true;
      resume(Effect.succeed({ received, code, error }));
    };
    const client: WebSocket.ClientOptions & { servername: string } = {
      ca: options.ca,
      servername: options.host,
      headers: { host: options.host },
    };
    const socket = new WebSocket(url, client);
    socket.on("open", () => {
      for (const frame of options.frames) socket.send(frame);
    });
    socket.on("message", (data: Buffer) => {
      received.push(data.toString("utf8"));
      if (received.length === options.frames.length) socket.close(1000, "done");
    });
    socket.on("unexpected-response", (_request, response) =>
      settle(null, `unexpected response ${response.statusCode}`),
    );
    socket.on("close", (code) => settle(code, null));
    socket.on("error", (error) => settle(null, error.message));
    return Effect.sync(() => socket.terminate());
  });
