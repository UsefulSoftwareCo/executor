import http, { type IncomingMessage, type OutgoingHttpHeaders } from "node:http";
import net from "node:net";
import { Effect } from "effect";
import { PreviewFailed, type Surface, surfaces } from "../../contracts/preview.ts";

export type Upstream =
  | { readonly kind: "tcp"; readonly port: number; readonly authorization?: string }
  | { readonly kind: "unix"; readonly socketPath: string };

export interface GatewayOptions {
  readonly name: string;
  readonly owner: string;
  readonly links: Readonly<Record<Surface, string>>;
  readonly upstream: Readonly<Record<Exclude<Surface, "home">, Upstream>>;
  readonly signInLink: () => Promise<string>;
  readonly summary: () => ReadonlyArray<readonly [string, string]>;
}

const identityHeader = "tailscale-user-login";
const strippedPrefix = "tailscale-";

const viewport =
  '<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover">';

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/gu, (character) => `&#${character.charCodeAt(0)};`);

const admitted = (request: IncomingMessage, owner: string) =>
  request.headers[identityHeader] === owner;

const forwardHeaders = (request: IncomingMessage, upstream: Upstream) => {
  const headers: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (name.startsWith(strippedPrefix) || value === undefined) continue;
    headers[name] = value;
  }
  if (upstream.kind === "tcp" && upstream.authorization !== undefined)
    headers.authorization = upstream.authorization;
  return headers;
};

const target = (upstream: Upstream) =>
  upstream.kind === "tcp"
    ? { host: "127.0.0.1", port: upstream.port }
    : { socketPath: upstream.socketPath };

const page = (options: GatewayOptions) => {
  const rows = options
    .summary()
    .map(([label, value]) => `<tr><th>${escapeHtml(label)}</th><td>${escapeHtml(value)}</td></tr>`)
    .join("");
  const link = (href: string, label: string, detail: string) =>
    `<a class="card" href="${escapeHtml(href)}"><b>${escapeHtml(label)}</b><span>${escapeHtml(detail)}</span></a>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">${viewport}<title>Preview ${escapeHtml(options.name)}</title>
<style>body{font:16px/1.4 system-ui,sans-serif;margin:0;padding:24px;background:#0b0b0c;color:#eee;max-width:640px}
h1{font-size:22px;margin:0 0 16px}.card{display:block;padding:16px;margin:0 0 12px;border:1px solid #333;border-radius:12px;color:#fff;text-decoration:none;background:#151517}
.card span{display:block;color:#aaa;font-size:14px;margin-top:4px}table{font-size:13px;color:#bbb;border-collapse:collapse;margin-top:20px}th{text-align:left;padding:2px 12px 2px 0;font-weight:500;color:#888}</style></head>
<body><h1>Executor preview: ${escapeHtml(options.name)}</h1>
${link("/open", "Open the app", "Signs this browser in with a fresh one-use link")}
${link(options.links.terminal, "Claude Code", "Terminal with the preview's MCP connected")}
${link(options.links.opencode, "opencode", "Chat UI with the preview's MCP connected")}
<table>${rows}</table></body></html>`;
};

const respond = (
  response: http.ServerResponse,
  status: number,
  body: string,
  type = "text/plain; charset=utf-8",
) => {
  response.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  response.end(body);
};

const proxy = (
  request: IncomingMessage,
  response: http.ServerResponse,
  upstream: Upstream,
  injectViewport: boolean,
) => {
  const rewrite =
    injectViewport &&
    request.method === "GET" &&
    (request.url === "/" || request.url?.startsWith("/?") === true);
  const headers = forwardHeaders(request, upstream);
  if (rewrite) headers["accept-encoding"] = "identity";
  const outgoing = http.request(
    { ...target(upstream), method: request.method, path: request.url, headers },
    (incoming) => {
      const type = incoming.headers["content-type"] ?? "";
      if (!rewrite || !type.includes("text/html")) {
        response.writeHead(incoming.statusCode ?? 502, incoming.headers);
        incoming.pipe(response);
        return;
      }
      const chunks: Array<Buffer> = [];
      incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
      incoming.on("end", () => {
        const html = Buffer.concat(chunks)
          .toString("utf8")
          .replace(/<head>/iu, `<head>${viewport}`);
        const { "content-length": _length, ...rest } = incoming.headers;
        response.writeHead(incoming.statusCode ?? 502, {
          ...rest,
          "content-length": Buffer.byteLength(html),
        });
        response.end(html);
      });
    },
  );
  outgoing.on("error", () => {
    if (!response.headersSent) respond(response, 502, "The preview service is not answering.");
    else response.destroy();
  });
  request.pipe(outgoing);
};

const upgrade = (
  request: IncomingMessage,
  socket: net.Socket,
  head: Buffer,
  upstream: Upstream,
) => {
  const connection =
    upstream.kind === "tcp"
      ? net.connect(upstream.port, "127.0.0.1")
      : net.connect(upstream.socketPath);
  const headers = forwardHeaders(request, upstream);
  connection.on("connect", () => {
    const lines = [`${request.method} ${request.url} HTTP/1.1`];
    for (const [name, value] of Object.entries(headers)) {
      for (const item of Array.isArray(value) ? value : [value]) lines.push(`${name}: ${item}`);
    }
    connection.write(`${lines.join("\r\n")}\r\n\r\n`);
    if (head.length > 0) connection.write(head);
    connection.pipe(socket);
    socket.pipe(connection);
  });
  connection.on("error", () => socket.destroy());
  socket.on("error", () => connection.destroy());
};

const listen = (server: http.Server) =>
  new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      const address = server.address();
      resolve(typeof address === "object" && address !== null ? address.port : 0);
    });
  });

export const startGateway = (options: GatewayOptions) =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: async () => {
        const servers: Array<http.Server> = [];
        const ports: Partial<Record<Surface, number>> = {};
        for (const surface of surfaces) {
          const server = http.createServer((request, response) => {
            if (!admitted(request, options.owner)) {
              respond(response, 403, "This preview admits only its owner's Tailscale login.");
              return;
            }
            if (surface !== "home") {
              proxy(request, response, options.upstream[surface], surface === "terminal");
              return;
            }
            const path = new URL(request.url ?? "/", "http://gateway").pathname;
            if (path === "/open") {
              options.signInLink().then(
                (link) => {
                  response.writeHead(302, { location: link, "cache-control": "no-store" });
                  response.end();
                },
                () =>
                  respond(response, 503, "Could not mint a sign-in link. Is the preview running?"),
              );
              return;
            }
            if (path === "/") {
              respond(response, 200, page(options), "text/html; charset=utf-8");
              return;
            }
            respond(response, 404, "Not found.");
          });
          server.on("upgrade", (request: IncomingMessage, socket: net.Socket, head: Buffer) => {
            if (surface === "home" || !admitted(request, options.owner)) {
              socket.end("HTTP/1.1 403 Forbidden\r\nconnection: close\r\n\r\n");
              return;
            }
            upgrade(request, socket, head, options.upstream[surface]);
          });
          servers.push(server);
          ports[surface] = await listen(server);
        }
        return { servers, ports: ports as Record<Surface, number> };
      },
      catch: (error) => new PreviewFailed({ step: "gateway", detail: String(error) }),
    }),
    ({ servers }) =>
      Effect.sync(() => {
        for (const server of servers) {
          server.closeAllConnections();
          server.close();
        }
      }),
  ).pipe(Effect.map(({ ports }) => ports));
