import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Result } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { makeOAuthProtocol } from "../src/implementation/oauth-protocol.ts";
import declarations from "./oauth-registration.verifies.ts";

const service = "https://api.refero.example";
const resource = service + "/mcp";

const registerWithRefero = (
  options: {
    readonly methods?: readonly string[];
    readonly issued?: Readonly<Record<string, unknown>>;
    readonly configured?: "client_secret_basic";
  } = {},
) =>
  Effect.gen(function* () {
    const httpClient = HttpClient.make((request, url) => {
      const reply = () => {
        if (url.href === resource)
          return new Response(null, {
            status: 401,
            headers: {
              "WWW-Authenticate": `Bearer resource_metadata="${service}/.well-known/oauth-protected-resource/mcp", scope="files:read"`,
            },
          });
        if (url.href === service + "/.well-known/oauth-protected-resource/mcp")
          return Response.json({ resource, authorization_servers: [service] });
        if (url.href === service + "/.well-known/oauth-authorization-server")
          return Response.json({
            issuer: service,
            authorization_endpoint: service + "/oauth/mcp_authorize",
            token_endpoint: service + "/oauth/token",
            registration_endpoint: service + "/oauth/register",
            code_challenge_methods_supported: ["S256"],
            scopes_supported: ["read", "files:read"],
            response_types_supported: ["code"],
            grant_types_supported: ["authorization_code", "client_credentials"],
            ...(options.methods === undefined
              ? {}
              : { token_endpoint_auth_methods_supported: options.methods }),
          });
        if (url.href === service + "/oauth/register")
          return Response.json(
            options.issued ?? {
              client_id: "J1Gyb3lQv6WC",
              redirect_uris: ["https://executor.example/callback"],
              scopes: ["read", "files:read"],
            },
            { status: 200 },
          );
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
      discover: resource,
      response: {},
    });
    if (discovered.grant !== "authorization_code")
      return yield* Effect.die("Expected browser sign-in");
    return yield* Effect.result(
      protocol.register(
        discovered.server,
        new URL("https://executor.example/callback"),
        discovered.scopes,
        options.configured,
      ),
    );
  });

tests(declarations, {
  "secretless-registration": property(
    {},
    () =>
      Effect.gen(function* () {
        const refero = yield* registerWithRefero();
        expect(Result.isSuccess(refero) && refero.success.client).toEqual({
          client_id: "J1Gyb3lQv6WC",
          token_endpoint_auth_method: "none",
        });

        const confidential = yield* registerWithRefero({
          issued: { client_id: "kept", client_secret: "issued-secret" },
        });
        expect(
          Result.isSuccess(confidential) && confidential.success.client.token_endpoint_auth_method,
        ).toBe("client_secret_basic");

        expect(
          Result.isFailure(yield* registerWithRefero({ methods: ["client_secret_basic"] })),
        ).toBe(true);
        expect(
          Result.isFailure(yield* registerWithRefero({ configured: "client_secret_basic" })),
        ).toBe(true);
        expect(
          Result.isFailure(
            yield* registerWithRefero({
              issued: { client_id: "named", token_endpoint_auth_method: "client_secret_basic" },
            }),
          ),
        ).toBe(true);

        const mixed = yield* registerWithRefero({ methods: ["client_secret_basic", "none"] });
        expect(Result.isSuccess(mixed) && mixed.success.client.token_endpoint_auth_method).toBe(
          "none",
        );
      }),
    { runs: 1 },
  ),
});
