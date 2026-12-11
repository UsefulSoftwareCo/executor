/**
 * OAuth declarations frozen for host protocol 14: `./oauth-6.ts`'s with `pkce: false` on declared
 * authorization-code endpoints. The module imports only `effect` and `./oauth.ts`, so no change
 * elsewhere in the repository can alter it.
 */
import { Schema } from "effect";
import {
  declaredAuthorizationQuery,
  HttpUrl,
  type OAuthClientAuth,
  OAuthSecretClientAuth,
  oauthOptions,
  tokenRequestOptions,
} from "./oauth.ts";

const declaredPkce = Schema.makeFilter(
  (config: { readonly pkce?: false; readonly tokenEndpointAuthMethod?: OAuthClientAuth }) =>
    config.pkce === false &&
    (config.tokenEndpointAuthMethod === undefined || config.tokenEndpointAuthMethod === "none")
      ? {
          path: ["pkce"],
          issue:
            "pkce: false requires tokenEndpointAuthMethod client_secret_post, client_secret_basic or client_secret_basic_raw.",
        }
      : undefined,
);

/**
 * OAuth endpoints and protocol choices frozen for protocol 14.
 */
export const OAuth2Config = Schema.Union([
  Schema.Struct({
    ...oauthOptions,
    discover: HttpUrl,
    authorizationServerMetadataUrl: Schema.optionalKey(HttpUrl),
    authorizationUrl: Schema.optionalKey(Schema.Never),
    tokenUrl: Schema.optionalKey(Schema.Never),
    revocationUrl: Schema.optionalKey(Schema.Never),
    scopes: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
  Schema.Struct({
    ...oauthOptions,
    authorizationUrl: HttpUrl,
    tokenUrl: HttpUrl,
    revocationUrl: Schema.optionalKey(HttpUrl),
    scopes: Schema.Array(Schema.String),
    issuer: Schema.optionalKey(HttpUrl),
    pkce: Schema.optionalKey(Schema.Literal(false)),
    discover: Schema.optionalKey(Schema.Never),
    authorizationServerMetadataUrl: Schema.optionalKey(Schema.Never),
  }).check(declaredAuthorizationQuery, declaredPkce),
  Schema.Struct({
    grant: Schema.Literal("client_credentials"),
    discover: HttpUrl,
    authorizationServerMetadataUrl: Schema.optionalKey(HttpUrl),
    authorizationUrl: Schema.optionalKey(Schema.Never),
    tokenUrl: Schema.optionalKey(Schema.Never),
    revocationUrl: Schema.optionalKey(Schema.Never),
    scopes: Schema.optionalKey(Schema.Array(Schema.String)),
    ...tokenRequestOptions,
    tokenEndpointAuthMethod: OAuthSecretClientAuth,
    resource: Schema.optionalKey(Schema.NullOr(HttpUrl)),
  }),
  Schema.Struct({
    grant: Schema.Literal("client_credentials"),
    tokenUrl: HttpUrl,
    revocationUrl: Schema.optionalKey(HttpUrl),
    scopes: Schema.Array(Schema.String),
    ...tokenRequestOptions,
    tokenEndpointAuthMethod: OAuthSecretClientAuth,
    resource: Schema.optionalKey(Schema.NullOr(HttpUrl)),
    authorizationUrl: Schema.optionalKey(Schema.Never),
    discover: Schema.optionalKey(Schema.Never),
    authorizationServerMetadataUrl: Schema.optionalKey(Schema.Never),
  }),
]);
export type OAuth2Config = typeof OAuth2Config.Type;
