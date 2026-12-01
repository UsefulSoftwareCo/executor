import { randomUUID } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import { Deferred, Effect } from "effect";

export const holdingDocument = (api: string) => ({
  openapi: "3.1.0",
  info: { title: "Reports", version: "1.0.0" },
  servers: [{ url: `${api}/v1` }],
  paths: {
    "/report": {
      get: {
        operationId: "GetReport",
        summary: "Read the long report",
        responses: {
          "200": {
            description: "The report, sent as it is written",
            content: { "text/plain": { schema: { type: "string" } } },
          },
        },
      },
    },
  },
});

export interface HoldOutcome {
  readonly bodyStarted: boolean;
  readonly closedWhileHeld: boolean;
  readonly heldMs: number | null;
}

export const holdingApi = Effect.gen(function* () {
  const token = `reports-${randomUUID()}`;
  const started = yield* Deferred.make<void>();
  const closed = yield* Deferred.make<void>();
  const held: Array<ServerResponse> = [];
  const state = { bodyStarted: false, closedWhileHeld: false, startedAt: 0, closedAt: 0 };
  const served: { url: string } = { url: "" };
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://api.test").pathname;
    if (path === "/openapi.json") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(holdingDocument(served.url)));
      return;
    }
    if (request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(401, { "content-type": "text/plain" });
      response.end("no");
      return;
    }
    if (request.method !== "GET" || path !== "/v1/report") {
      response.writeHead(404, { "content-type": "text/plain" });
      response.end("not found");
      return;
    }
    response.writeHead(200, { "content-type": "text/plain" });
    response.flushHeaders();
    response.write("the first part of a long report\n", () => {
      state.bodyStarted = true;
      state.startedAt = Date.now();
      Deferred.doneUnsafe(started, Effect.void);
    });
    held.push(response);
    response.on("close", () => {
      if (response.writableEnded) return;
      state.closedWhileHeld = true;
      state.closedAt = Date.now();
      Deferred.doneUnsafe(closed, Effect.void);
    });
  });
  yield* Effect.acquireRelease(
    Effect.callback<void>((resume) => {
      server.listen(0, "127.0.0.1", () => resume(Effect.void));
    }),
    () =>
      Effect.callback<void>((resume) => {
        for (const response of held) if (!response.writableEnded) response.end();
        server.closeAllConnections();
        server.close(() => resume(Effect.void));
      }),
  );
  const address = server.address();
  if (address === null || typeof address === "string")
    return yield* Effect.die("The stand-in API requires a TCP listener");
  served.url = `http://127.0.0.1:${address.port}`;
  return {
    url: served.url,
    token,
    bodyStarted: Deferred.await(started),
    closedWhileHeld: (within: `${number} seconds`) =>
      Deferred.await(closed).pipe(Effect.timeoutOption(within), Effect.asVoid),
    outcome: Effect.sync((): HoldOutcome => ({
      bodyStarted: state.bodyStarted,
      closedWhileHeld: state.closedWhileHeld,
      heldMs: state.closedWhileHeld ? state.closedAt - state.startedAt : null,
    })),
  };
});

export const holdingToolsApp = (api: string) => ({
  path: "index.ts",
  content: `import { Accounts, McpServer, Provider } from "apps";
import { OpenApi } from "apps/openapi";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";

export const accounts = Accounts.declare({
  app: {
    reports: Provider.apiKey({ name: "Reports", label: "Reports key", hosts: [${JSON.stringify(new URL(api).host)}] }),
  },
});

export const Reports = OpenApi.tools({
  prefix: "reports",
  description: "A report service whose answers arrive slowly.",
  source: { url: ${JSON.stringify(`${api}/openapi.json`)} },
  allowedOrigin: ${JSON.stringify(api)},
  http: Effect.map(accounts.app.reports, (account) => account.http),
});

export const app = Layer.mergeAll(Reports).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "report-tools",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
`,
});
