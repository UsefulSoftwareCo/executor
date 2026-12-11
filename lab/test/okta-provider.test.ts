import { expect } from "@effect/vitest";
import { freshConnectionHttpClient, property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { mintOAuthClient, standIn, standInExchanges } from "../src/implementation/stand-ins.ts";
import declarations from "./okta-provider.verifies.ts";

const Token = Schema.Struct({
  access_token: Schema.optionalKey(Schema.String),
  refresh_token: Schema.optionalKey(Schema.String),
  id_token: Schema.optionalKey(Schema.String),
  token_type: Schema.optionalKey(Schema.String),
  issued_token_type: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String),
});

const idTokenType = "urn:ietf:params:oauth:token-type:id_token";
const idJagType = "urn:ietf:params:oauth:token-type:id-jag";
const server = "/oauth2/default/v1";

tests(declarations, {
  "exchanges-only-what-okta-exchanges": property(
    {
      audience: Schema.Literals(["https://partner.example.test", "api://partner"]),
      wrongPath: Schema.Literals(["/elsewhere", "/callback/extra", "/"]),
      secretTail: Schema.Literals(["x", "0", "-"]),
    },
    ({ audience, wrongPath, secretTail }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const client = yield* HttpClient.HttpClient;
          const provider = yield* standIn("okta");
          const redirect = "http://127.0.0.1:9/callback";
          const registered = yield* mintOAuthClient(provider, redirect);
          const another = yield* mintOAuthClient(provider, redirect);
          const credentials = (issued: typeof registered) => ({
            client_id: issued.client_id ?? "",
            client_secret: issued.client_secret ?? "",
          });
          const signIn = { scope: "openid offline_access", state: "s".repeat(40) };
          const authorize = (redirectUri: string) =>
            client.execute(
              HttpClientRequest.get(`${provider.url}${server}/authorize`).pipe(
                HttpClientRequest.setUrlParams({
                  ...signIn,
                  client_id: credentials(registered).client_id,
                  redirect_uri: redirectUri,
                  response_type: "code",
                }),
              ),
            );
          expect((yield* authorize(redirect)).status).toBe(200);
          expect((yield* authorize(`http://127.0.0.1:9${wrongPath}`)).status).toBe(400);
          const approved = yield* client.execute(
            HttpClientRequest.post(`${provider.url}${server}/authorize/callback`).pipe(
              HttpClientRequest.bodyUrlParams({
                ...signIn,
                user_ref: "testuser@okta.local",
                redirect_uri: redirect,
                client_id: credentials(registered).client_id,
              }),
            ),
          );
          const code = new URL(approved.headers["location"] ?? "", redirect).searchParams.get(
            "code",
          );
          expect(code).not.toBeNull();
          const token = (parameters: Readonly<Record<string, string>>) =>
            client
              .execute(
                HttpClientRequest.post(`${provider.url}${server}/token`).pipe(
                  HttpClientRequest.acceptJson,
                  HttpClientRequest.bodyUrlParams(parameters),
                ),
              )
              .pipe(
                Effect.flatMap((response) => response.json),
                Effect.map(Schema.decodeUnknownSync(Token)),
              );
          const withCode = (clientSecret: string) =>
            token({
              ...credentials(registered),
              client_secret: clientSecret,
              grant_type: "authorization_code",
              code: code ?? "",
              redirect_uri: redirect,
            });
          const secret = credentials(registered).client_secret;
          expect((yield* withCode(`${secret}${secretTail}`)).error).toBe("invalid_client");
          const signedIn = yield* withCode(secret);
          expect(signedIn.id_token).toBeDefined();
          expect((yield* withCode(secret)).error).toBe("invalid_grant");

          const refreshed = yield* token({
            ...credentials(registered),
            grant_type: "refresh_token",
            refresh_token: signedIn.refresh_token ?? "",
          });
          expect(refreshed.id_token).toBeDefined();
          expect(refreshed.refresh_token).not.toBe(signedIn.refresh_token);

          const exchange = (
            issued: typeof registered,
            parameters: Readonly<Record<string, string>>,
          ) =>
            token({
              ...credentials(issued),
              grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
              subject_token: refreshed.id_token ?? "",
              subject_token_type: idTokenType,
              ...parameters,
            });
          const asked = { requested_token_type: idJagType, audience };
          expect(yield* exchange(registered, asked)).toMatchObject({
            token_type: "N_A",
            issued_token_type: idJagType,
          });
          expect((yield* exchange(another, asked)).error).toBe("invalid_grant");
          expect((yield* exchange(registered, { audience })).error).toBe("invalid_request");
          expect((yield* exchange(registered, { requested_token_type: idJagType })).error).toBe(
            "invalid_request",
          );

          const recorded = yield* standInExchanges(provider);
          expect(recorded.map((entry) => `${entry.method} ${entry.path} ${entry.status}`)).toEqual([
            `GET ${server}/authorize 200`,
            `GET ${server}/authorize 400`,
            `POST ${server}/authorize/callback 302`,
            `POST ${server}/token 401`,
            `POST ${server}/token 200`,
            `POST ${server}/token 400`,
            `POST ${server}/token 200`,
            `POST ${server}/token 200`,
            `POST ${server}/token 400`,
            `POST ${server}/token 400`,
            `POST ${server}/token 400`,
          ]);
        }),
      ).pipe(
        Effect.provide(freshConnectionHttpClient),
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      ),
    { runs: 6 },
  ),
});
