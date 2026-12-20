import { expect } from "@effect/vitest";
import { freshConnectionHttpClient, property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { mintOAuthClient, standIn, standInExchanges } from "../src/implementation/stand-ins.ts";
import declarations from "./oauth-provider.verifies.ts";

const Token = Schema.Struct({
  access_token: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String),
});

tests(declarations, {
  "refuses-what-a-provider-refuses": property(
    {
      path: Schema.Literals(["/api/oauth/callback", "/oauth/return", "/callback"]),
      wrongPath: Schema.Literals(["/elsewhere", "/api/oauth/callback/extra", "/"]),
      secretTail: Schema.Literals(["x", "0", "-"]),
    },
    ({ path, wrongPath, secretTail }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const client = yield* HttpClient.HttpClient;
          const provider = yield* standIn("github");
          const redirect = `http://127.0.0.1:9${path}`;
          const registered = yield* mintOAuthClient(provider, redirect);
          const clientId = registered.client_id ?? "";
          const secret = registered.client_secret ?? "";
          const authorize = (redirectUri: string) =>
            client.execute(
              HttpClientRequest.get(`${provider.url}/login/oauth/authorize`).pipe(
                HttpClientRequest.setUrlParams({
                  client_id: clientId,
                  redirect_uri: redirectUri,
                  state: "s".repeat(40),
                  scope: "read:user",
                }),
              ),
            );
          expect((yield* authorize(redirect)).status).toBe(200);
          expect((yield* authorize(`http://127.0.0.1:9${wrongPath}`)).status).toBe(400);
          const approved = yield* client.execute(
            HttpClientRequest.post(`${provider.url}/login/oauth/callback`).pipe(
              HttpClientRequest.bodyUrlParams({
                login: "admin",
                redirect_uri: redirect,
                scope: "read:user",
                state: "s".repeat(40),
                client_id: clientId,
              }),
            ),
          );
          const code = new URL(approved.headers["location"] ?? "", redirect).searchParams.get(
            "code",
          );
          expect(code).not.toBeNull();
          const exchange = (clientSecret: string) =>
            client
              .execute(
                HttpClientRequest.post(`${provider.url}/login/oauth/access_token`).pipe(
                  HttpClientRequest.acceptJson,
                  HttpClientRequest.bodyUrlParams({
                    client_id: clientId,
                    client_secret: clientSecret,
                    code: code ?? "",
                    redirect_uri: redirect,
                  }),
                ),
              )
              .pipe(
                Effect.flatMap((response) => response.json),
                Effect.map(Schema.decodeUnknownSync(Token)),
              );
          expect((yield* exchange(`${secret}${secretTail}`)).error).toBe(
            "incorrect_client_credentials",
          );
          expect((yield* exchange(secret)).access_token).toBeDefined();
          expect((yield* exchange(secret)).error).toBe("bad_verification_code");
          const recorded = yield* standInExchanges(provider);
          expect(recorded.map((entry) => `${entry.method} ${entry.path} ${entry.status}`)).toEqual([
            "GET /login/oauth/authorize 200",
            "GET /login/oauth/authorize 400",
            "POST /login/oauth/callback 302",
            "POST /login/oauth/access_token 200",
            "POST /login/oauth/access_token 200",
            "POST /login/oauth/access_token 200",
          ]);
        }),
      ).pipe(
        Effect.provide(freshConnectionHttpClient),
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      ),
    { runs: 6 },
  ),
});
