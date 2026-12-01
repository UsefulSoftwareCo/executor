/**
 * Serve emulators.dev from this runner: the emulate-hosts Worker (the code emulators.dev runs,
 * built by `scripts/ci/emulators.sh bundle`) under miniflare, behind HTTPS on 127.0.0.1:443.
 *
 *   node scripts/ci/emulators-server.ts <worker.js> <state dir>
 *   node scripts/ci/emulators-server.ts --services <worker.js> <file>   writes the service ids, ends
 *
 * The Worker routes on its request URL's host (`<service>.emulators.dev` or the apex), so each
 * request is passed on as `https://<Host><path>`, redirects unfollowed, bodies streamed both ways.
 * `<state>/leaf.pem` and `<state>/leaf.key` are the certificate it serves; `scripts/ci/emulators.sh
 * start` makes them, signed by a CA it makes for this job and adds to every trust store the job's
 * processes read, so TLS verification stays on everywhere. Once listening it writes the service
 * ids the Worker serves to `<state>/services`, one per line, for the hosts file.
 *
 * Miniflare keeps the URL's host, which the Worker routes on, but sends the HTTP `Host` header as
 * its own address, so the emulator's ledger records `127.0.0.1:<port>` as a request's `host`
 * header. No scenario reads it.
 *
 * `EMULATORS_PORT` changes the port, to try it on a machine whose port 443 is in use.
 *
 * WebSocket upgrades are carried through to the Worker as the hosted service carries them: the
 * client's upgrade is accepted here and each message and close is relayed to and from the
 * Worker's end of the socket, which miniflare returns for a request with `Upgrade: websocket`.
 * Without this, Node closes an upgrade's socket unanswered and the client's open fails.
 *
 * Each request taking over a second is logged to stdout (method, service host and status only;
 * the path can hold an instance's unguessable name).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Miniflare, type WebSocket as WorkerWebSocket } from "miniflare";
import { WebSocketServer } from "ws";

const servicesOnly = process.argv[2] === "--services";
const [bundle, state] = process.argv.slice(servicesOnly ? 3 : 2);
if (bundle === undefined || state === undefined) {
  console.error(
    "Usage: node scripts/ci/emulators-server.ts [--services] <worker.js> <state dir | file>",
  );
  process.exit(2);
}

const mf = new Miniflare({
  modules: [{ type: "ESModule", path: "emulate-hosts.js", contents: readFileSync(bundle, "utf8") }],
  compatibilityDate: "2026-06-08",
  compatibilityFlags: ["nodejs_compat"],
  bindings: { EMULATE_HOST_SUFFIX: "emulators.dev" },
  durableObjects: { EMULATOR: "EmulatorDurableObject" },
});
await mf.ready;

const serviceList = async () => {
  const answer = await mf.dispatchFetch("https://emulators.dev/_emulate/services", {
    headers: { accept: "application/json" },
  });
  if (!answer.ok) throw new Error(`The Worker's catalog answered ${answer.status}.`);
  const catalog = (await answer.json()) as
    | { services?: ReadonlyArray<{ id?: unknown }> }
    | ReadonlyArray<{ id?: unknown }>;
  const services = Array.isArray(catalog) ? catalog : (catalog.services ?? []);
  const ids = services.map(({ id }) => id);
  if (ids.length === 0 || !ids.every((id) => typeof id === "string" && /^[a-z0-9-]+$/u.test(id)))
    throw new Error("The Worker's catalog lists no usable service ids.");
  return ids.map((id) => `${id}\n`).join("");
};
if (servicesOnly) {
  writeFileSync(state, await serviceList());
  await mf.dispose();
  process.exit(0);
}

const readAll = async (stream: NodeJS.ReadableStream): Promise<Uint8Array> => {
  const parts: Buffer[] = [];
  for await (const part of stream) parts.push(part as Buffer);
  return Buffer.concat(parts);
};

const dropped = new Set([
  "connection",
  "keep-alive",
  "transfer-encoding",
  "content-encoding",
  "content-length",
]);

const server = createServer(
  { key: readFileSync(`${state}/leaf.key`), cert: readFileSync(`${state}/leaf.pem`) },
  (request, response) => {
    const started = Date.now();
    const host = request.headers.host ?? "emulators.dev";
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers))
      if (value !== undefined && !name.startsWith(":"))
        for (const one of Array.isArray(value) ? value : [value]) headers.append(name, one);
    // external: undici fails a fetch whose streamed body is still unread when the Worker answers.
    const body =
      request.method === "GET" || request.method === "HEAD"
        ? Promise.resolve(undefined)
        : readAll(request);
    body
      .then((bytes) =>
        mf.dispatchFetch(`https://${host}${request.url ?? "/"}`, {
          method: request.method,
          headers,
          body: bytes,
          redirect: "manual",
        }),
      )
      .then(async (answer) => {
        const out: Record<string, string | string[]> = {};
        answer.headers.forEach((value, name) => {
          if (!dropped.has(name) && name !== "set-cookie") out[name] = value;
        });
        const length = answer.headers.get("content-length");
        if (length !== null && !answer.headers.has("content-encoding"))
          out["content-length"] = length;
        const cookies = answer.headers.getSetCookie();
        if (cookies.length > 0) out["set-cookie"] = cookies;
        response.writeHead(answer.status, out);
        if (answer.body === null) {
          response.end();
        } else {
          await pipeline(Readable.fromWeb(answer.body as never), response).catch(
            (error: unknown) => {
              console.log(
                `broken body: ${request.method} ${host}: ${String(error).split("\n")[0]}`,
              );
              response.destroy();
            },
          );
        }
        const ms = Date.now() - started;
        if (ms > 1_000) console.log(`slow: ${request.method} ${host} ${answer.status} in ${ms} ms`);
      })
      .catch((error: unknown) => {
        console.log(`failed: ${request.method} ${host}: ${String(error).split("\n")[0]}`);
        if (!response.headersSent) response.writeHead(502);
        response.end();
      });
  },
);
const sockets = new WebSocketServer({ noServer: true });
server.on("upgrade", (request, socket, head) => {
  const host = request.headers.host ?? "emulators.dev";
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers))
    if (value !== undefined && !name.startsWith(":") && !name.startsWith("sec-websocket-"))
      for (const one of Array.isArray(value) ? value : [value]) headers.append(name, one);
  headers.set("upgrade", "websocket");
  mf.dispatchFetch(`https://${host}${request.url ?? "/"}`, { headers, redirect: "manual" })
    .then(async (answer) => {
      const worker = answer.webSocket as WorkerWebSocket | null;
      if (answer.status !== 101 || worker === null) {
        const text = answer.body === null ? "" : await answer.text();
        socket.end(
          `HTTP/1.1 ${answer.status} ${answer.statusText || "Error"}\r\n` +
            `content-type: ${answer.headers.get("content-type") ?? "text/plain"}\r\n` +
            `content-length: ${Buffer.byteLength(text)}\r\nconnection: close\r\n\r\n${text}`,
        );
        return;
      }
      worker.accept();
      sockets.handleUpgrade(request, socket, head, (client) => {
        let closed = false;
        const code = (value: number) => (value === 1005 || value === 1006 ? 1000 : value);
        // external: workerd hands binary frames to the Worker side as a Blob, read asynchronously.
        let queue: Promise<void> = Promise.resolve();
        worker.addEventListener("message", (event) => {
          const data = event.data as string | ArrayBuffer | Blob;
          queue = queue.then(async () => {
            const frame = data instanceof Blob ? Buffer.from(await data.arrayBuffer()) : data;
            if (client.readyState === client.OPEN) client.send(frame);
          });
        });
        worker.addEventListener("close", (event) => {
          if (closed) return;
          closed = true;
          client.close(code(event.code), event.reason);
        });
        client.on("message", (data, isBinary) => {
          worker.send(
            isBinary ? new Uint8Array(data as Buffer) : (data as Buffer).toString("utf8"),
          );
        });
        client.on("close", (value, reason) => {
          if (closed) return;
          closed = true;
          worker.close(code(value), reason.toString());
        });
        client.on("error", () => client.terminate());
      });
    })
    .catch((error: unknown) => {
      console.log(`failed upgrade: ${host}: ${String(error).split("\n")[0]}`);
      socket.destroy();
    });
});

const port = Number(process.env.EMULATORS_PORT ?? 443);
server.listen(port, "127.0.0.1", async () => {
  const services = await serviceList();
  writeFileSync(`${state}/services`, services);
  console.log(
    `Serving emulators.dev and ${services.split("\n").length - 1} service hosts on 127.0.0.1:${port}.`,
  );
});
