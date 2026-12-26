import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { createCatalog } from "../src/index.ts";
import declarations from "./google-workspace.verifies.ts";

const metadataPath = "/.well-known/oauth-protected-resource";
const advertised = ["https://example.com/auth/everything", "https://example.com/auth/metadata"];

const listsWithoutCredentials = HttpClient.make((request, url) => {
  const reply = () => {
    if (url.pathname === "/.well-known/oauth-authorization-server")
      return Response.json({
        issuer: "https://accounts.google.com",
        authorization_endpoint: "https://accounts.google.com/o/oauth2/v2/auth",
        token_endpoint: "https://oauth2.googleapis.com/token",
        code_challenge_methods_supported: ["plain", "S256"],
        token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic"],
      });
    if (url.pathname.startsWith(`${metadataPath}/`))
      return Response.json({
        resource: url.origin + url.pathname.slice(metadataPath.length),
        authorization_servers: ["https://accounts.google.com/"],
        scopes_supported: advertised,
      });
    if (request.method !== "POST" || request.body._tag !== "Uint8Array")
      return new Response(null, { status: 404 });
    const { id, method } = JSON.parse(new TextDecoder().decode(request.body.body));
    if (id === undefined) return new Response(null, { status: 202 });
    return Response.json({
      jsonrpc: "2.0",
      id,
      result:
        method === "initialize"
          ? {
              protocolVersion: "2025-11-25",
              capabilities: { tools: {} },
              serverInfo: { name: "StatelessServer", version: "ESF" },
            }
          : { tools: [] },
    });
  };
  return Effect.succeed(HttpClientResponse.fromWeb(request, reply()));
});

const added = (url: string) =>
  createCatalog({
    egress: {
      client: listsWithoutCredentials,
      policy: { allowLoopbackHttp: false, allowedHttpOrigins: [] },
    },
  })
    .custom({ kind: "mcp", name: "Google", url })
    .pipe(
      Effect.map(({ files }) => {
        const source = (path: string) => {
          const file = files.find((entry) => entry.path === path);
          return file !== undefined && "content" in file ? file.content : "";
        };
        return {
          signsIn: source("index.ts").includes(
            "user: { accounts: { service: provider.many() } } }",
          ),
          provider: source("provider.ts"),
        };
      }),
    );

const google = (scope: string) => `https://www.googleapis.com/auth/${scope}`;
const servers: Readonly<Record<string, ReadonlyArray<string>>> = {
  gmailmcp: ["https://mail.google.com/", google("gmail.settings.basic")],
  drivemcp: [google("drive")],
  docsmcp: [google("documents")],
  sheetsmcp: [google("spreadsheets")],
  slidesmcp: [google("presentations")],
  calendarmcp: [google("calendar")],
  chatmcp: [google("chat.messages.create"), google("chat.messages.readonly")],
  tasksmcp: [google("tasks")],
  people: [google("contacts.readonly"), google("directory.readonly")],
};

tests(declarations, {
  "asks-for-sign-in": property(
    {},
    () =>
      Effect.gen(function* () {
        for (const [name, scopes] of Object.entries(servers))
          for (const path of ["/mcp/v1", "/mcp/v1self"]) {
            const host = `${name}.googleapis.com`;
            const { signsIn, provider } = yield* added(`https://${host}${path}`);
            expect(signsIn, host).toBe(true);
            expect(provider).toContain(`hosts: ["${host}"]`);
            expect(provider).toContain(`"discover": "https://${host}${path}"`);
            for (const scope of scopes) expect(provider).toContain(`"${scope}"`);
            for (const scope of advertised) expect(provider).not.toContain(scope);
            expect(provider).toContain("Use this client for an AI-powered agent");
          }
        for (const other of [
          "https://mcp.example.com/mcp/v1",
          "https://gmailmcp.googleapis.com.example.com/mcp/v1",
          "https://people.googleapis.com/v1/mcp",
        ]) {
          const { signsIn, provider } = yield* added(other);
          expect(signsIn, other).toBe(false);
          expect(provider).not.toContain('"scopes"');
        }
      }),
    { runs: 1 },
  ),
});
