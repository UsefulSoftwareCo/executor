import { Effect } from "effect";

export const iconsAt = "/dashboard/api/apps-host/icons";
import { createHash } from "node:crypto";
import { createServer, request as httpRequest } from "node:http";

export const pixel =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
export const pixelBytes = Buffer.from(pixel, "base64");
export const oversized = Buffer.concat([pixelBytes.subarray(0, 8), Buffer.alloc(70 * 1024)]);
export const notAnImage = Buffer.from("plain words, not a picture");
export const fetchedPng = Buffer.concat([pixelBytes, Buffer.from("fetched")]);
export const serverPng = Buffer.concat([pixelBytes, Buffer.from("server")]);
export const lightPng = Buffer.concat([pixelBytes, Buffer.from("light")]);
export const darkPng = Buffer.concat([pixelBytes, Buffer.from("dark")]);
export const movedPng = Buffer.concat([pixelBytes, Buffer.from("moved")]);
export const scriptSvg = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><script>document.title = "ran"</script><circle cx="8" cy="8" r="7"/></svg>',
);
export const handlerSvg = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" onload="document.title = \'ran\'"><circle cx="8" cy="8" r="7"/></svg>',
);
export const serverScriptSvg = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><script>document.title = "server"</script></svg>',
);
export const hashOf = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

export const iconApp = (served: string) => ({
  path: "index.ts",
  content: `import { McpServer } from "apps";
import { Effect, Layer } from "effect";
import { McpProtocol, McpSchema } from "effect/ai";

const tool = new McpSchema.Tool({
  name: "ping",
  description: "Answers pong",
  inputSchema: { type: "object" },
  annotations: { readOnlyHint: true },
  icons: [
    { src: "data:image/png;base64,${pixel}", mimeType: "image/png", sizes: ["1x1"] },
    { src: "data:image/png;base64,${oversized.toString("base64")}", mimeType: "image/png" },
    { src: "data:image/png;base64,${notAnImage.toString("base64")}", mimeType: "image/png" },
    { src: "${served}/icon.png" },
    { src: "${served}/moved" },
    { src: "data:image/svg+xml;base64,${scriptSvg.toString("base64")}", mimeType: "image/svg+xml" },
    { src: "data:image/svg+xml;base64,${handlerSvg.toString("base64")}", mimeType: "image/svg+xml" },
  ],
});

export const app = McpServer.toolCatalog({
  list: Effect.succeed([tool]),
  call: (name) =>
    Effect.succeed(
      name === "ping"
        ? McpSchema.CallToolResult.make({
            content: [McpSchema.TextContent.make({ type: "text", text: "pong" })],
          })
        : undefined,
    ),
}).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "icons",
      version: "1.0.0",
      icons: [
        { src: "data:image/png;base64,${serverPng.toString("base64")}" },
        { src: "data:image/svg+xml;base64,${serverScriptSvg.toString("base64")}" },
        { src: "data:image/png;base64,${lightPng.toString("base64")}", theme: "light" },
        { src: "data:image/png;base64,${darkPng.toString("base64")}", theme: "dark" },
      ],
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
`,
});

export const iconManifest = {
  path: "package.json",
  content: JSON.stringify({
    name: "icons",
    private: true,
    type: "module",
    dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
  }),
};

export const iconServer = Effect.acquireRelease(
  Effect.callback<{ readonly port: number; readonly close: () => void }>((resume) => {
    const server = createServer((request, response) => {
      if (request.url === "/icon.png") {
        response.writeHead(200, { "content-type": "image/png" });
        response.end(fetchedPng);
        return;
      }
      if (request.url === "/moved") {
        const port = (server.address() as { port: number }).port;
        response.writeHead(302, { location: `http://localhost:${port}/elsewhere.png` });
        response.end();
        return;
      }
      if (request.url === "/elsewhere.png") {
        response.writeHead(200, { "content-type": "image/png" });
        response.end(movedPng);
        return;
      }
      response.writeHead(404);
      response.end();
    });
    server.listen(0, "127.0.0.1", () =>
      resume(
        Effect.succeed({
          port: (server.address() as { port: number }).port,
          close: () => server.close(),
        }),
      ),
    );
  }),
  (server) => Effect.sync(server.close),
);

export const atAppAddress = (origin: string, app: string, path: string) =>
  Effect.callback<{ readonly status: number; readonly body: Buffer }, Error>((resume) => {
    const server = new URL(origin);
    const chunks: Array<Buffer> = [];
    const sent = httpRequest(
      {
        host: server.hostname,
        port: server.port,
        path,
        method: "GET",
        headers: { host: `${app.replace(/^app_/u, "app-")}.localhost:${server.port}` },
      },
      (response) => {
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resume(Effect.succeed({ status: response.statusCode ?? 0, body: Buffer.concat(chunks) })),
        );
      },
    );
    sent.on("error", (error) => resume(Effect.fail(error)));
    sent.end();
  });

export const builtSvg = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="#3a7"/></svg>\n',
);

export const iconPage = [
  { path: "ui/dist/index.html", content: "<!doctype html><title>Icons</title><p>Icons</p>\n" },
  { path: "ui/dist/icon.svg", content: builtSvg.toString("utf8") },
];
