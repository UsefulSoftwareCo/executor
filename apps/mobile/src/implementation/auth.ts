import Constants from "expo-constants";
import * as AuthSession from "expo-auth-session";
import * as SecureStore from "expo-secure-store";
import { Clock, Effect, Option, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { cloud, CloudUnavailable, Session, SignedOut, SignInFailed } from "../contracts/cloud.ts";

// external: Cloud accepts native OAuth redirects only on a reverse-domain private-use scheme without an authority, so the scheme is the bundle identifier.
const redirectUri = () => {
  const scheme = Constants.expoConfig?.scheme;
  if (typeof scheme !== "string") throw new Error("The app config has no URL scheme.");
  return `${scheme}:/auth/callback`;
};

const scope = "executor offline_access";

const Token = Schema.Struct({
  access_token: Schema.NonEmptyString,
  refresh_token: Schema.NonEmptyString,
  expires_in: Schema.Number,
});

const fetchJson = <A>(request: HttpClientRequest.HttpClientRequest, schema: Schema.Decoder<A>) =>
  HttpClient.execute(request).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
    Effect.provide(FetchHttpClient.layer),
  );

const form = (url: string, body: Record<string, string>) =>
  HttpClientRequest.post(url).pipe(HttpClientRequest.bodyUrlParams(new URLSearchParams(body)));

const discover = Effect.gen(function* () {
  const resource = yield* fetchJson(
    HttpClientRequest.get(`${cloud.api}/.well-known/oauth-protected-resource/api`),
    Schema.Struct({
      resource: Schema.String,
      authorization_servers: Schema.NonEmptyArray(Schema.String),
    }),
  );
  if (resource.resource !== `${cloud.api}/api`)
    return yield* new SignInFailed({ reason: "discovery" });
  const issuer = resource.authorization_servers[0];
  const issuerUrl = new URL(issuer);
  const metadata = yield* fetchJson(
    HttpClientRequest.get(
      `${issuerUrl.origin}/.well-known/oauth-authorization-server${issuerUrl.pathname.replace(/\/$/u, "")}`,
    ),
    Schema.Struct({
      issuer: Schema.String,
      authorization_endpoint: Schema.String,
      token_endpoint: Schema.String,
      registration_endpoint: Schema.String,
    }),
  );
  if (metadata.issuer !== issuer) return yield* new SignInFailed({ reason: "discovery" });
  return {
    issuer,
    resource: resource.resource,
    authorization: metadata.authorization_endpoint,
    token: metadata.token_endpoint,
    registration: metadata.registration_endpoint,
  };
}).pipe(
  Effect.catchTag(
    ["HttpClientError", "SchemaError"],
    () => new SignInFailed({ reason: "discovery" }),
  ),
);

const clientKey = "executor.client";

const Client = Schema.Struct({
  issuer: Schema.String,
  redirectUri: Schema.String,
  clientId: Schema.NonEmptyString,
});

const savedClient = (issuer: string, redirect: string) =>
  Effect.promise(() => SecureStore.getItemAsync(clientKey)).pipe(
    Effect.flatMap((raw) =>
      raw === null
        ? Effect.succeed(Option.none<string>())
        : Schema.decodeUnknownEffect(Schema.fromJsonString(Client))(raw).pipe(
            Effect.map((client) =>
              client.issuer === issuer && client.redirectUri === redirect
                ? Option.some(client.clientId)
                : Option.none<string>(),
            ),
            Effect.orElseSucceed(() => Option.none<string>()),
          ),
    ),
  );

const registeredClient = (endpoints: Effect.Success<typeof discover>, redirect: string) =>
  Effect.gen(function* () {
    const saved = yield* savedClient(endpoints.issuer, redirect);
    if (Option.isSome(saved)) return saved.value;
    const registered = yield* HttpClientRequest.bodyJson(
      HttpClientRequest.post(endpoints.registration),
      {
        client_name: "Executor for iPhone",
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        redirect_uris: [redirect],
        scope,
      },
    ).pipe(
      Effect.flatMap((request) =>
        fetchJson(request, Schema.Struct({ client_id: Schema.NonEmptyString })),
      ),
      Effect.mapError(() => new SignInFailed({ reason: "registration" })),
    );
    yield* Effect.promise(() =>
      SecureStore.setItemAsync(
        clientKey,
        JSON.stringify({
          issuer: endpoints.issuer,
          redirectUri: redirect,
          clientId: registered.client_id,
        }),
      ),
    );
    return registered.client_id;
  });

const forgetClient = Effect.promise(() => SecureStore.deleteItemAsync(clientKey));

export const signIn = Effect.gen(function* () {
  const endpoints = yield* discover;
  const redirect = redirectUri();
  const clientId = yield* registeredClient(endpoints, redirect);
  const request = new AuthSession.AuthRequest({
    clientId,
    redirectUri: redirect,
    scopes: scope.split(" "),
    usePKCE: true,
    prompt: AuthSession.Prompt.Consent,
    extraParams: { resource: endpoints.resource },
  });
  const result = yield* Effect.promise(() =>
    request.promptAsync({ authorizationEndpoint: endpoints.authorization }),
  );
  if (result.type === "error" && result.params.error === "invalid_client") {
    yield* forgetClient;
    return yield* new SignInFailed({ reason: "registration" });
  }
  if (result.type !== "success" || typeof result.params.code !== "string")
    return yield* new SignInFailed({ reason: "cancelled" });
  if (request.codeVerifier === undefined) return yield* new SignInFailed({ reason: "exchange" });
  const token = yield* fetchJson(
    form(endpoints.token, {
      grant_type: "authorization_code",
      client_id: clientId,
      code: result.params.code,
      code_verifier: request.codeVerifier,
      redirect_uri: redirect,
      resource: endpoints.resource,
    }),
    Token,
  ).pipe(Effect.mapError(() => new SignInFailed({ reason: "exchange" })));
  const now = yield* Clock.currentTimeMillis;
  const session: Session = {
    clientId,
    accessToken: token.access_token,
    refreshToken: token.refresh_token,
    expiresAt: now + token.expires_in * 1000,
  };
  return session;
});

export const refresh = (saved: Session) =>
  Effect.gen(function* () {
    const endpoints = yield* discover.pipe(Effect.mapError(() => new CloudUnavailable()));
    const response = yield* HttpClient.execute(
      form(endpoints.token, {
        grant_type: "refresh_token",
        client_id: saved.clientId,
        refresh_token: saved.refreshToken,
      }),
    ).pipe(
      Effect.provide(FetchHttpClient.layer),
      Effect.mapError(() => new CloudUnavailable()),
    );
    if (response.status === 400 || response.status === 401) return yield* new SignedOut();
    if (response.status !== 200) return yield* new CloudUnavailable();
    const token = yield* HttpClientResponse.schemaBodyJson(Token)(response).pipe(
      Effect.mapError(() => new CloudUnavailable()),
    );
    const now = yield* Clock.currentTimeMillis;
    const session: Session = {
      clientId: saved.clientId,
      accessToken: token.access_token,
      refreshToken: token.refresh_token,
      expiresAt: now + token.expires_in * 1000,
    };
    return session;
  });

export const revokeGrant = (session: Session) =>
  HttpClient.execute(
    HttpClientRequest.post(`${cloud.api}/api/context/revoke`).pipe(
      HttpClientRequest.bearerToken(session.accessToken),
    ),
  ).pipe(Effect.provide(FetchHttpClient.layer), Effect.ignore);
