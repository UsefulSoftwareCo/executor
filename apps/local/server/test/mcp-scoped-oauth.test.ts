import { expect } from "@effect/vitest";
import { localInstallation, tests } from "@executor-js/lab";
import { LocalAuthApi } from "@executor-js/local-server/auth";
import { Effect, Redacted, Schema } from "effect";
import {
  FetchHttpClient,
  HttpClientRequest,
  HttpClientResponse,
  type HttpClient,
} from "effect/http";
import declarations from "./mcp-scoped-oauth.verifies.ts";

const redirect = "http://127.0.0.1:9876/callback";
const connections = "/dashboard/api/mcp/connections";
const create = (admin: HttpClient.HttpClient, id: string) =>
  admin
    .execute(
      HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post(connections), {
        id,
        name: id,
        apps: [],
      }),
    )
    .pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Struct({ url: Schema.String }))));
const revoke = (admin: HttpClient.HttpClient, id: string) =>
  admin
    .post(`${connections}/${id}/revoke`)
    .pipe(Effect.map((response) => expect(response.status).toBe(200)));

tests(declarations, {
  "authorize-saved-connection": () =>
    Effect.gen(function* () {
      const start = yield* localInstallation;
      yield* Effect.scoped(
        Effect.gen(function* () {
          const previous = yield* start({ browserOrigin: "https://previous.example" });
          const admin = yield* previous.http();
          expect((yield* create(admin, "saved")).url).toBe(
            "https://previous.example/mcp?connection=saved",
          );
          yield* create(admin, "revoked");
          yield* revoke(admin, "revoked");
        }),
      );
      const host = yield* start();
      const admin = yield* host.http();
      const origin = host.baseUrl;
      const fresh = yield* create(admin, "fresh");
      const agent = yield* host.http({ credential: "none" });
      const register = yield* agent.execute(
        HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post("/api/auth/oauth2/register"), {
          client_name: "Local MCP client",
          redirect_uris: [redirect],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        }),
      );
      expect(register.status).toBe(201);
      const client = yield* HttpClientResponse.schemaBodyJson(
        Schema.Struct({ client_id: Schema.String, resources: Schema.Array(Schema.String) }),
      )(register);
      expect(client.resources.every((url) => !new URL(url).searchParams.has("connection"))).toBe(
        true,
      );
      const authorize = (resource: string) =>
        Effect.gen(function* () {
          const response = yield* agent
            .execute(
              HttpClientRequest.get("/api/auth/oauth2/authorize", { accept: "text/html" }).pipe(
                HttpClientRequest.setUrlParams({
                  client_id: client.client_id,
                  redirect_uri: redirect,
                  response_type: "code",
                  scope: "mcp offline_access",
                  code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
                  code_challenge_method: "S256",
                  state: "local-client",
                  resource,
                }),
              ),
            )
            .pipe(
              Effect.provideService(FetchHttpClient.RequestInit, {
                mode: "same-origin",
                redirect: "manual",
              }),
            );
          expect(response.status).toBe(302);
          return new URL(response.headers["location"] ?? "", origin);
        });
      const metadata = yield* agent.get(
        "/.well-known/oauth-protected-resource/mcp?connection=saved&elicitation_mode=model",
      );
      const { resource } = yield* HttpClientResponse.schemaBodyJson(
        Schema.Struct({ resource: Schema.String }),
      )(metadata);
      expect(resource).toBe(`${origin}/mcp?connection=saved`);
      const listed = yield* admin.get(connections);
      expect(yield* listed.json).toMatchObject([
        { id: "saved", url: resource },
        { id: "fresh", url: fresh.url },
      ]);
      for (const target of [
        `${origin}/mcp`,
        fresh.url,
        ...["native", "browser", "automatic"].map((mode) => `${resource}&elicitation_mode=${mode}`),
      ]) {
        const page = yield* authorize(target);
        expect(page.pathname).toBe("/mcp/authorize");
        expect(page.searchParams.get("resource")).toBe(target);
      }
      for (const id of ["unknown", "revoked"]) {
        const refused = yield* authorize(`${origin}/mcp?connection=${id}`);
        expect(refused.searchParams.get("error")).toBe("invalid_target");
      }
      const page = yield* authorize(resource);
      expect(page.pathname).toBe("/mcp/authorize");
      const browser = yield* host.http({ credential: "none", origin });
      const operator = yield* host.api(LocalAuthApi);
      const link = yield* operator.auth.pair();
      const paired = yield* browser.execute(
        HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post("/auth/exchange"), {
          token: new URL(Redacted.value(link.url)).hash.replace("#pair=", ""),
        }),
      );
      expect(paired.status).toBe(200);
      const consent = yield* browser.execute(
        HttpClientRequest.bodyJsonUnsafe(
          HttpClientRequest.post("/api/auth/oauth2/consent", { acceptJson: true }),
          {
            accept: true,
            oauth_query: page.search.slice(1),
          },
        ),
      );
      expect(consent.status).toBe(200);
      const callback = yield* HttpClientResponse.schemaBodyJson(
        Schema.Struct({ url: Schema.String }),
      )(consent);
      const code = new URL(callback.url).searchParams.get("code");
      expect(code).not.toBeNull();
      const token = yield* agent.execute(
        HttpClientRequest.bodyUrlParams(HttpClientRequest.post("/api/auth/oauth2/token"), {
          grant_type: "authorization_code",
          client_id: client.client_id,
          redirect_uri: redirect,
          code: code ?? "",
          code_verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
          resource,
        }),
      );
      expect(token.status).toBe(200);
      const issued = yield* HttpClientResponse.schemaBodyJson(
        Schema.Struct({ access_token: Schema.RedactedFromValue(Schema.String) }),
      )(token);
      const whoami = agent.execute(
        HttpClientRequest.bearerToken(HttpClientRequest.get("/mcp/whoami"), issued.access_token),
      );
      expect(yield* (yield* whoami).json).toMatchObject({
        access: { kind: "connection", id: "saved", apps: 0 },
        mode: "model",
      });
      yield* revoke(admin, "saved");
      expect((yield* whoami).status).toBe(401);
      expect((yield* authorize(resource)).searchParams.get("error")).toBe("invalid_target");
    }),
});
