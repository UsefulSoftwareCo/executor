import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { makeOAuthProtocol } from "../src/implementation/oauth-protocol.ts";
import declarations from "./oauth-resource-scopes.verifies.ts";

const highLevel = "https://services.leadconnectorhq.com/mcp";
const advertised = [
  "contacts.readonly",
  "wallet.readonly",
  "workflows.readonly",
  "emails/templates.readonly",
  "emails/templates.write",
  "emails/campaigns.readonly",
  "emails/campaigns.write",
  "emails/stats.readonly",
  "files.readonly",
  "socialplanner/comments.readonly",
  "socialplanner/comments.write",
  "socialplanner/post.write",
];

const signInScopes = (
  resource: string,
  options: { readonly scopes?: string[]; readonly challenge?: string } = {},
) =>
  Effect.gen(function* () {
    const metadata = resource + "/.well-known/oauth-protected-resource/mcp";
    const challenge = `Bearer resource_metadata="${metadata}"`;
    const httpClient = HttpClient.make((request, url) => {
      const reply = () => {
        if (url.href === resource + "/")
          return new Response(null, {
            status: 401,
            headers: {
              "WWW-Authenticate":
                options.challenge === undefined
                  ? challenge
                  : `Basic, Bearer \t realm="${"Files and contacts. ".repeat(50)}", resource_metadata="${metadata}", scope = "${options.challenge}"`,
            },
          });
        if (url.href === metadata)
          return Response.json({
            resource,
            authorization_servers: [resource],
            scopes_supported: advertised,
          });
        if (url.pathname === "/.well-known/oauth-authorization-server" + new URL(resource).pathname)
          return Response.json({
            issuer: resource,
            authorization_endpoint: resource + "/authorize",
            token_endpoint: resource + "/token",
            token_endpoint_auth_methods_supported: ["none"],
            scopes_supported: advertised,
          });
        return new Response(null, { status: 404 });
      };
      return Effect.succeed(HttpClientResponse.fromWeb(request, reply()));
    });
    const protocol = makeOAuthProtocol({
      httpClient,
      clientName: "Executor",
      urlPolicy: { allowLoopbackHttp: false, allowedHttpOrigins: [] },
    });
    const discovered = yield* protocol.discover({
      type: "oauth2",
      discover: resource + "/",
      response: {},
      ...(options.scopes === undefined ? {} : { scopes: options.scopes }),
    });
    if (discovered.grant !== "authorization_code")
      return yield* Effect.die("Expected browser sign-in");
    const { authorizationUrl } = yield* protocol.authorize({
      server: discovered.server,
      scopes: discovered.scopes,
      client: { client_id: "test", token_endpoint_auth_method: "none" },
      redirectUri: "https://example.com/callback",
    });
    return new URL(authorizationUrl).searchParams.get("scope");
  });

tests(declarations, {
  "highlevel-mcp": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* signInScopes(highLevel)).toBe(
          "contacts.readonly workflows.readonly socialplanner/post.write",
        );
        expect(yield* signInScopes("https://other.example/mcp")).toBe(advertised.join(" "));
        expect(yield* signInScopes("https://services.leadconnectorhq.com/other")).toBe(
          advertised.join(" "),
        );
        expect(yield* signInScopes(highLevel, { scopes: ["files.readonly"] })).toBe(
          "files.readonly",
        );
        expect(yield* signInScopes(highLevel, { challenge: "wallet.readonly" })).toBe(
          "wallet.readonly",
        );
      }),
    { runs: 1 },
  ),
});
