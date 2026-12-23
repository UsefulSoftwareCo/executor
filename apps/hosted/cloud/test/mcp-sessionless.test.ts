import { expect } from "@effect/vitest";
import {
  McpAccess,
  McpAuthentication,
  McpUnauthorized,
  singleResourceOrigin,
} from "@executor-js/hosted-server";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { McpProtocol, McpServer } from "effect/ai";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { readMcpRequestBody } from "../src/implementation/mcp-forward.ts";
import { authenticatedSessionlessMcp } from "../src/implementation/mcp-sessionless.ts";
import declarations from "./mcp-sessionless.verifies.ts";

const origin = "https://example.test";
const roots = { jsonrpc: "2.0", method: "notifications/roots/list_changed" };
const post = (message: unknown, headers: Record<string, string> = {}) =>
  new Request(origin + "/mcp", {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      authorization: "Bearer valid",
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(message),
  });

tests(declarations, {
  "roots-without-session": property(
    {},
    () =>
      Effect.gen(function* () {
        const transport = (protocols: Parameters<typeof McpServer.layerHttp>[0]["protocols"]) =>
          Effect.gen(function* () {
            const { handler, dispose } = HttpRouter.toWebHandler(
              McpServer.layerHttp({ name: "Executor", version: "0.1.0", path: "/mcp", protocols }),
              { disableLogger: true },
            );
            yield* Effect.addFinalizer(() => Effect.promise(dispose));
            return handler;
          });
        const everyVersion = yield* transport([
          McpProtocol.v2026_07_28,
          McpProtocol.v2025_11_25,
          McpProtocol.v2025_06_18,
          McpProtocol.v2025_03_26,
        ]);
        const nativeVersions = yield* transport([McpProtocol.v2025_11_25, McpProtocol.v2025_06_18]);
        const access = Schema.decodeUnknownSync(McpAccess)({
          userId: "user",
          clientId: "client",
          access: { organization: "org", owner: "owner", role: "member" },
          grant: { id: "grant", policy: { kind: "all" }, target: { kind: "mcp", mode: "model" } },
        });
        let forwarded = 0;
        const send = (request: Request, caller: McpAccess = access) =>
          authenticatedSessionlessMcp(readMcpRequestBody, () =>
            Effect.sync(() => {
              forwarded++;
              return HttpServerResponse.empty({ status: 204 });
            }),
          ).pipe(
            Effect.provideService(
              HttpServerRequest.HttpServerRequest,
              HttpServerRequest.fromWeb(request),
            ),
            Effect.provideService(McpAuthentication, {
              origin,
              issuer: origin,
              resourceOrigins: singleResourceOrigin(origin),
              authenticate: (headers) =>
                headers.get("authorization") !== "Bearer valid"
                  ? Effect.fail(new McpUnauthorized())
                  : Effect.succeed(caller),
              browserGrant: () => Effect.die("unexpected browser grant"),
              describe: () => Effect.die("unexpected describe"),
            }),
          );

        const native: McpAccess = {
          ...access,
          grant: { ...access.grant, target: { kind: "mcp", mode: "native" } },
        };
        const versions = [
          undefined,
          "2024-11-05",
          "2025-03-26",
          "2025-06-18",
          "2025-11-25",
          "2026-07-28",
          "unsupported",
        ];
        const metadata = (version: string) => ({
          ...roots,
          params: {
            _meta: {
              "io.modelcontextprotocol/protocolVersion": version,
              "io.modelcontextprotocol/clientInfo": { name: "client", version: "1" },
              "io.modelcontextprotocol/clientCapabilities": { roots: { listChanged: true } },
            },
          },
        });
        const withoutCapabilities = (version: string) => ({
          ...roots,
          params: { _meta: { "io.modelcontextprotocol/protocolVersion": version } },
        });
        for (const [caller, handler, answered] of [
          [access, everyVersion, true],
          [native, nativeVersions, false],
        ] as const)
          for (const version of versions)
            for (const message of [
              roots,
              { ...roots, params: {} },
              { ...roots, params: { _meta: { progressToken: 1 } } },
              ...(answered && version === "2026-07-28"
                ? [metadata(version), withoutCapabilities(version)]
                : []),
            ])
              for (const named of [
                {},
                { "mcp-method": "tools/list" },
                ...(JSON.stringify(message).includes("clientCapabilities")
                  ? []
                  : [{ "mcp-method": roots.method }]),
              ]) {
                const request = () =>
                  post(message, {
                    ...(version === undefined ? {} : { "mcp-protocol-version": version }),
                    ...named,
                  });
                const expected = yield* Effect.promise(() => handler(request()));
                const reply = HttpServerResponse.toWeb(yield* send(request(), caller));
                expect(reply.status).toBe(expected.status);
                expect(reply.status).toBe(400);
                expect(reply.headers.get("content-type")).toBe(
                  expected.headers.get("content-type"),
                );
                expect(reply.headers.get("cache-control")).toBe("no-store");
                expect(yield* Effect.promise(() => reply.text())).toBe(
                  yield* Effect.promise(() => expected.text()),
                );
              }
        const burst = yield* Effect.all(
          Array.from({ length: 64 }, () => send(post(roots))),
          { concurrency: "unbounded" },
        );
        expect(burst.map(({ status }) => status)).toEqual(Array.from({ length: 64 }, () => 400));
        expect((yield* send(post(roots, { authorization: "Bearer expired" }))).status).toBe(401);
        expect((yield* send(post(roots, { origin: "https://elsewhere.test" }))).status).toBe(403);
        expect(forwarded).toBe(0);

        for (const request of [
          post(roots, { "mcp-session-id": "session" }),
          post(roots, { "content-type": "text/plain" }),
          post(roots, { accept: "*/*" }),
          post(roots, { accept: "application/json, text/event-stream;q=0" }),
          post({ ...roots, params: null }),
          post(metadata("2026-07-28"), { "mcp-protocol-version": "2025-11-25" }),
          post(metadata("2026-07-28"), {
            "mcp-protocol-version": "2026-07-28",
            "mcp-method": "notifications/roots/list_changed",
          }),
          post({ ...roots, id: 1 }),
          post([roots]),
          post({ jsonrpc: "2.0", method: "notifications/cancelled" }),
          post({ jsonrpc: "2.0", method: "initialize", id: 1 }),
          post({ jsonrpc: "2.0", method: "tools/call", id: 1 }),
        ])
          expect((yield* send(request)).status).toBe(204);
        expect(
          (yield* send(post(roots), {
            ...access,
            grant: { ...access.grant, target: { kind: "api" } },
          })).status,
        ).toBe(204);
      }),
    { runs: 1 },
  ),
});
