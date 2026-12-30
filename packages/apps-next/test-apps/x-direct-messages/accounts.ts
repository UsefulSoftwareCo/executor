import { Accounts, Provider, Settings } from "apps";
import { Effect, Schema } from "effect";
import { HttpClientResponse } from "effect/http";
import { xApi, xAuthorize } from "./x-endpoint.ts";

const apiHost = new URL(xApi).host;

const Me = Schema.Struct({
  data: Schema.Struct({ id: Schema.String, username: Schema.String, name: Schema.String }),
});

export const X = Provider.oauth2({
  name: "X",
  authorizationUrl: xAuthorize,
  tokenUrl: `${xApi}/2/oauth2/token`,
  revocationUrl: `${xApi}/2/oauth2/revoke`,
  scopes: ["dm.read", "dm.write", "tweet.read", "users.read", "offline.access"],
  hosts: [apiHost],
  check: (account) =>
    account.http.get(`${xApi}/2/users/me`).pipe(
      Effect.flatMap(Provider.checkStatus),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(Me)),
      Effect.map(({ data }) => ({
        externalId: data.id,
        username: data.username,
        displayName: data.name,
      })),
    ),
});

export const XApp = Provider.apiKey({
  name: "X app",
  label: "Bearer token",
  guide:
    "The app's Bearer Token from the X developer portal (Keys and tokens). It registers the app's webhook.",
  hosts: [apiHost],
});

export const accounts = Accounts.declare({
  user: { x: X },
  app: { xApp: XApp },
});

export const settings = Settings.declare({
  X_CLIENT_SECRET: Settings.secret("X OAuth 2.0 client secret", {
    description:
      "X signs its webhook deliveries with this. The same secret registered with Executor for the X OAuth client.",
  }),
});
