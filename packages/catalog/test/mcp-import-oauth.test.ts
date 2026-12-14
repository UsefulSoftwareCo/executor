import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { CustomAppInput } from "../src/contracts/imports.ts";
import { generateCustomApp } from "../src/implementation/custom.ts";
import declarations from "./mcp-import-oauth.verifies.ts";

const origin = "https://travel.example";
const server = origin + "/mcp";

const importApp = (requireOAuth?: boolean, offersOAuth = true, requiresOAuth = false) =>
  generateCustomApp(
    Schema.decodeUnknownSync(CustomAppInput)({
      kind: "mcp",
      name: "Travel",
      url: server,
      ...(requireOAuth === undefined ? {} : { requireOAuth }),
    }),
    {
      egress: {
        policy: { allowLoopbackHttp: false, allowedHttpOrigins: [] },
        client: HttpClient.make((request, url) => {
          const reply = () => {
            if (request.method === "POST" && url.href === server) {
              if (requiresOAuth) return new Response(null, { status: 401 });
              if (request.body._tag !== "Uint8Array") return new Response(null, { status: 400 });
              const method = JSON.parse(new TextDecoder().decode(request.body.body)).method;
              if (method === "initialize")
                return Response.json({
                  jsonrpc: "2.0",
                  id: 1,
                  result: { protocolVersion: "2025-11-25" },
                });
              if (method === "notifications/initialized")
                return new Response(null, { status: 202 });
              if (method === "tools/list")
                return Response.json({ jsonrpc: "2.0", id: 2, result: { tools: [] } });
            }
            if (offersOAuth && url.pathname === "/.well-known/oauth-protected-resource/mcp")
              return Response.json({ resource: server, authorization_servers: [origin] });
            if (offersOAuth && url.pathname === "/.well-known/oauth-authorization-server")
              return Response.json({
                issuer: origin,
                authorization_endpoint: origin + "/authorize",
                token_endpoint: origin + "/token",
                registration_endpoint: origin + "/register",
                token_endpoint_auth_methods_supported: ["none"],
              });
            return new Response(null, { status: 404 });
          };
          return Effect.succeed(HttpClientResponse.fromWeb(request, reply()));
        }),
      },
    },
  );

tests(declarations, {
  "uses-oauth-when-requested": property(
    {},
    () =>
      Effect.gen(function* () {
        const signedIn = yield* importApp(true);
        const publicApp = yield* importApp();
        const protectedApp = yield* importApp(undefined, true, true);
        const publicOnly = yield* importApp(undefined, false);
        const source = (app: typeof signedIn) => {
          const index = app.files.find((file) => file.path === "index.ts");
          return index && "content" in index ? index.content : undefined;
        };
        expect(source(signedIn)).toContain("user: { accounts: { service: provider.many() } }");
        expect(source(signedIn)).toContain("headers: headers(account)");
        expect(source(protectedApp)).toContain("headers: headers(account)");
        expect(publicApp.files.some((file) => file.path === "provider.ts")).toBe(true);
        expect(source(publicApp)).toContain("defineApp({}");
        expect(source(publicOnly)).toContain("defineApp({}");
        const refused = yield* Effect.flip(importApp(true, false));
        expect(refused.reason).toContain("did not advertise usable OAuth sign-in");
      }),
    { runs: 1 },
  ),
});
