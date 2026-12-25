import { expect, it } from "@effect/vitest";
import { Accounts, McpServer, Provider, RemoteMcp } from "apps";
import * as Testing from "apps/testing";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

const Service = Provider.apiKey({ name: "Service", label: "Key", hosts: ["remote.example.test"] });
const accounts = Accounts.declare({
  user: { mail: Provider.many(Service), single: Service },
});

const server = McpServer.layerHttpRequestScoped({
  name: "remote-accounts",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
});

const proxied = (http: RemoteMcp.Options<HttpClient.HttpClient>["http"]) =>
  RemoteMcp.proxy({
    url: "https://remote.example.test/mcp",
    prefix: "remote",
    description: "A remote members sign in to.",
    http,
  }).pipe(Layer.provide(server));

/**
 * A remote that speaks only 2025-11-25 and opens a numbered session at each `initialize`, with the
 * credential and the session each `tools/call` arrived with.
 */
const remote = () => {
  const calls: Array<{ readonly credential: string; readonly session: string }> = [];
  let sessions = 0;
  const http = HttpClient.make((request) =>
    Effect.sync(() => {
      const answered = (body: object | null, status = 200, headers: Record<string, string> = {}) =>
        HttpClientResponse.fromWeb(
          request,
          new Response(body === null ? null : JSON.stringify({ jsonrpc: "2.0", ...body }), {
            status,
            headers: { "content-type": "application/json", ...headers },
          }),
        );
      if (request.method !== "POST") return answered(null, request.method === "DELETE" ? 204 : 405);
      const message =
        request.body._tag === "Uint8Array"
          ? JSON.parse(new TextDecoder().decode(request.body.body))
          : {};
      const { id, method } = message;
      if (id === undefined) return answered(null, 202);
      switch (method) {
        case "initialize":
          sessions += 1;
          return answered(
            {
              id,
              result: {
                protocolVersion: "2025-11-25",
                capabilities: { tools: {} },
                serverInfo: { name: "accounts", version: "1.0.0" },
              },
            },
            200,
            { "mcp-session-id": `s${sessions}` },
          );
        case "tools/list":
          return answered({
            id,
            result: { tools: [{ name: "echo", inputSchema: { type: "object" } }] },
          });
        case "tools/call":
          calls.push({
            credential: request.headers["authorization"] ?? "none",
            session: request.headers["mcp-session-id"] ?? "none",
          });
          return answered({ id, result: { content: [{ type: "text", text: "done" }] } });
        default:
          return answered({ id, error: { code: -32601, message: "Method not found" } });
      }
    }),
  );
  return { calls, http };
};

const echoAs = (test: Testing.TestApp, session = "chat") =>
  test.callTool("remote.echo", { text: "x" }, { as: "u1", session });

it.effect("each of a member's accounts keeps one session of its own", () =>
  Effect.gen(function* () {
    const { calls, http } = remote();
    let chosen = 0;
    const test = yield* Testing.make(
      proxied(Effect.map(accounts.user.mail.mine, (all) => all[chosen]!.http)),
      { http, print: "none", tokens: { "mail:u1#a": "token-a", "mail:u1#b": "token-b" } },
    );
    for (const at of [0, 1, 0, 1]) {
      chosen = at;
      yield* echoAs(test);
    }
    expect(new Set(calls.map((call) => call.session)).size).toBe(2);
    for (const { credential, session } of calls)
      expect(
        calls.filter((call) => call.session === session).map((call) => call.credential),
      ).toEqual([credential, credential]);
  }).pipe(Effect.scoped),
);

it.effect("a slot's calls go on the session of its current credential", () =>
  Effect.gen(function* () {
    const { calls, http } = remote();
    const linked = { token: "token-a" };
    const test = yield* Testing.make(
      proxied(Effect.map(accounts.user.single.mine, (account) => account.http)),
      { http, print: "none", tokens: { "single:u1": linked } },
    );
    yield* echoAs(test);
    yield* echoAs(test);
    linked.token = "token-b";
    yield* echoAs(test);
    expect(calls.map((call) => call.credential)).toEqual([
      "Bearer token-a",
      "Bearer token-a",
      "Bearer token-b",
    ]);
    expect(calls[1]?.session).toBe(calls[0]?.session);
    expect(calls[2]?.session).not.toBe(calls[0]?.session);
  }).pipe(Effect.scoped),
);

it.effect("a client the author composed opens a session for each call", () =>
  Effect.gen(function* () {
    let chosen = 0;
    const { calls, http } = remote();
    const test = yield* Testing.make(
      proxied(
        Effect.map(accounts.user.mail.mine, (all) =>
          HttpClient.mapRequest(all[chosen]!.http, HttpClientRequest.setHeader("x-app", "notes")),
        ),
      ),
      { http, print: "none", tokens: { "mail:u1#a": "token-a", "mail:u1#b": "token-b" } },
    );
    yield* echoAs(test);
    chosen = 1;
    yield* echoAs(test);
    expect(calls.map((call) => call.credential)).toEqual(["Bearer token-a", "Bearer token-b"]);
    expect(calls[1]?.session).not.toBe(calls[0]?.session);
  }).pipe(Effect.scoped),
);
