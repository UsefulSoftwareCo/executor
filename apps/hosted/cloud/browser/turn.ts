import { connect } from "cloudflare:sockets";
declare const WebSocketPair: typeof import("@cloudflare/workers-types").WebSocketPair;

const credentials = async (secret: string) => {
  const username = Math.floor(Date.now() / 1000 + 2100) + ":" + crypto.randomUUID();
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(username));
  return { username, credential: btoa(String.fromCharCode(...new Uint8Array(signature))) };
};

export async function turn(request: Request, host: string, secret: string) {
  if (request.method === "POST") {
    return Response.json(
      {
        sender: await credentials(secret),
        receiver: { urls: "turns:" + host + ":5349?transport=tcp", ...(await credentials(secret)) },
      },
      { headers: { "cache-control": "no-store" } },
    );
  }
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
    return new Response(null, { status: 403 });
  const socket = connect({ hostname: host, port: 5349 }, { secureTransport: "on" });
  const [client, server] = Object.values(new WebSocketPair());
  if (!client || !server) throw new Error("Missing TURN transport");
  server.binaryType = "arraybuffer";
  server.accept();
  const writer = socket.writable.getWriter();
  let pending = 0;
  let closed = false;
  const end = () => {
    if (closed) return;
    closed = true;
    void socket.close().catch(() => undefined);
    server.close();
  };
  server.addEventListener("close", end);
  server.addEventListener("error", end);
  server.addEventListener("message", ({ data }) => {
    if (
      !(data instanceof ArrayBuffer) ||
      data.byteLength > 131072 ||
      (pending += data.byteLength) > 1048576
    )
      return end();
    void writer.write(new Uint8Array(data)).then(() => {
      pending -= data.byteLength;
    }, end);
  });
  void socket.readable
    .pipeTo(
      new WritableStream({
        write(data) {
          server.send(data);
        },
      }),
    )
    .then(end, end);
  const init = { status: 101, webSocket: client };
  return new Response(null, init);
}
