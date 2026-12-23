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
        const { handler, dispose } = HttpRouter.toWebHandler(
          McpServer.layerHttp({
            name: "Executor",
            version: "0.1.0",
            path: "/mcp",
            protocols: [
              McpProtocol.v2026_07_28,
              McpProtocol.v2025_11_25,
              McpProtocol.v2025_06_18,
              McpProtocol.v2025_03_26,
            ],
          }),
          { disableLogger: true },
        );
        yield* Effect.addFinalizer(() => Effect.promise(dispose));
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

        for (const version of [undefined, "2025-03-26", "2025-06-18", "2025-11-25"]) {
          const request = () =>
            post(roots, version === undefined ? {} : { "mcp-protocol-version": version });
          const expected = yield* Effect.promise(() =>
            handler(request()).then((response) => response.json()),
          );
          const replies = yield* Effect.all(
            Array.from({ length: 16 }, () => send(request())),
            { concurrency: "unbounded" },
          );
          for (const reply of replies) {
            expect(reply.status).toBe(400);
            expect(reply.headers["cache-control"]).toBe("no-store");
            expect(yield* Effect.promise(() => HttpServerResponse.toWeb(reply).json())).toEqual(
              expected,
            );
          }
        }
        const parameterized = yield* send(
          post(roots, {
            accept: "Text/Event-Stream, application/json",
            "content-type": "Application/JSON; charset=utf-8",
          }),
        );
        expect(parameterized.status).toBe(400);
        expect((yield* send(post(roots, { authorization: "Bearer expired" }))).status).toBe(401);
        expect((yield* send(post(roots, { origin: "https://elsewhere.test" }))).status).toBe(403);
        expect(forwarded).toBe(0);

        expect(
          (yield* send(post(roots, { "mcp-protocol-version": "2025-03-26" }), {
            ...access,
            grant: { ...access.grant, target: { kind: "mcp", mode: "native" } },
          })).status,
        ).toBe(204);
        for (const { headers, status } of [
          { headers: { "content-type": "text/plain" }, status: 415 },
          { headers: { accept: "application/json" }, status: 406 },
          { headers: { accept: "*/*" }, status: 406 },
          { headers: { accept: "application/json, text/event-stream;q=0" }, status: 406 },
        ]) {
          const response = yield* Effect.promise(() => handler(post(roots, headers)));
          expect(response.status).toBe(status);
          expect((yield* send(post(roots, headers))).status).toBe(204);
        }
        for (const request of [
          post(roots, { "mcp-session-id": "session" }),
          post(roots, { "mcp-protocol-version": "2026-07-28" }),
          post(roots, { "mcp-protocol-version": "unsupported" }),
          post({
            ...roots,
            params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } },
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
