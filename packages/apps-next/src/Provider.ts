/**
 * Linkable services. A provider says how a person signs in (OAuth or an API
 * key), where its token is meant for, and how its `check` tells that an account
 * works and who it is. Executor does the signing in, keeps the grant and renews it; the
 * app only ever asks for a token.
 *
 * ```ts
 * export const GitHub = Provider.oauth2({
 *   name: "GitHub",
 *   authorizationUrl: "https://github.com/login/oauth/authorize",
 *   tokenUrl: "https://github.com/login/oauth/access_token",
 *   scopes: ["repo"],
 *   hosts: ["api.github.com"],
 *   check: (account) =>
 *     account.http.get("https://api.github.com/user").pipe(
 *       Effect.flatMap(Provider.checkStatus),
 *       Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Struct({ id: Schema.Number, login: Schema.String }))),
 *       Effect.map((me) => ({ externalId: String(me.id), username: me.login }))
 *     )
 * })
 *
 * export const Linear = Provider.apiKey({ name: "Linear", label: "API key", hosts: ["api.linear.app"] })
 * ```
 */
import { Effect, Schema } from "effect";
import type { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import type { Account, AccountError } from "./Accounts.ts";
import type {
  AccountCheckKind,
  OAuth2Method,
  ProviderAuthMethod,
  ProviderDescription,
  SecretsMethod,
} from "./contract.ts";

/**
 * Why a check found the account not working. `unauthorized`: the credential was refused.
 * `forbidden`: it works but may not do what the app needs. `rate_limited`: the service is limiting
 * requests. `unavailable`: the service did not answer, or answered 408 or 5xx. `rejected`: the
 * service refused it for another reason.
 */
export type CheckKind = Exclude<AccountCheckKind, "unverified">;

/** A check's failure: its kind, and a message the person reads where they link and on the app's page. */
export interface CheckFailure {
  readonly kind: CheckKind;
  readonly message: string;
}

/** Who the account is at the service. `externalId` is what link hooks and webhooks match the account by. */
export interface Identity {
  readonly externalId?: string | undefined;
  readonly displayName?: string | undefined;
  readonly username?: string | undefined;
  readonly email?: string | undefined;
  readonly avatarUrl?: string | undefined;
  readonly profileUrl?: string | undefined;
}

/**
 * The check could not tell whether the account works, e.g. the service answers without
 * credentials. Shown with its message; it is not counted as a bad credential.
 */
export class Unverified extends Schema.TaggedError<Unverified>()("Unverified", {
  message: Schema.String,
}) {}

/**
 * An account's check: given the linked account, succeed with who it is, or fail with a
 * {@link CheckFailure}. {@link Unverified}, and any other failure (an HTTP or decoding error),
 * means the account could not be verified, not that its credential is bad.
 */
export type Check = (
  account: Account,
) => Effect.Effect<
  Identity,
  CheckFailure | Unverified | HttpClientError.HttpClientError | Schema.SchemaError | AccountError,
  HttpClient.HttpClient
>;

export interface Provider {
  readonly description: ProviderDescription;
  readonly check?: Check | undefined;
}

/** A slot that holds several accounts of one provider: linking another adds it, never replaces one. */
export interface Many<P extends Provider = Provider> {
  readonly many: P;
}

/** Let a member (or the app) link several accounts of this provider under one name. */
export const many = <P extends Provider>(provider: P): Many<P> => ({ many: provider });

/** Fail a check with a kind and the message a person reads. */
export const fail = (kind: CheckKind, message: string): Effect.Effect<never, CheckFailure> =>
  Effect.fail({ kind, message });

/**
 * The kind a reply's status says, or `undefined` for a 2xx: 401 `unauthorized`; 429, or a 403
 * with `retry-after` or `x-ratelimit-remaining: 0`, `rate_limited`; a 403 whose
 * `www-authenticate` names `insufficient_scope`, `forbidden`; any other 403 `rejected`; 408 and
 * 5xx `unavailable`; anything else `rejected`.
 */
export const statusKind = (
  response: HttpClientResponse.HttpClientResponse,
): CheckKind | undefined => {
  const status = response.status;
  if (status >= 200 && status < 300) return undefined;
  if (status === 401) return "unauthorized";
  const headers = response.headers;
  if (
    status === 429 ||
    (status === 403 &&
      (headers["retry-after"] !== undefined || headers["x-ratelimit-remaining"] === "0"))
  )
    return "rate_limited";
  if (status === 403)
    return (headers["www-authenticate"] ?? "").includes("insufficient_scope")
      ? "forbidden"
      : "rejected";
  if (status === 408 || status >= 500) return "unavailable";
  return "rejected";
};

/** Pass a 2xx reply on; fail any other with {@link statusKind}'s kind, "The service answered N.". */
export const checkStatus = (
  response: HttpClientResponse.HttpClientResponse,
): Effect.Effect<HttpClientResponse.HttpClientResponse, CheckFailure> => {
  const kind = statusKind(response);
  return kind === undefined
    ? Effect.succeed(response)
    : fail(kind, `The service answered ${response.status}.`);
};

/** A provider with any number of sign-in methods, by name. `oauth2` and `apiKey` cover one method each. */
export const make = (options: {
  readonly name: string;
  readonly auth: Readonly<Record<string, ProviderAuthMethod>>;
  readonly hosts?: ReadonlyArray<string>;
  readonly check?: Check;
}): Provider => ({
  description: {
    name: options.name,
    auth: options.auth,
    ...(options.hosts === undefined ? {} : { hosts: [...new Set(options.hosts)].sort() }),
    ...(options.check === undefined ? {} : { checked: true as const }),
  },
  ...(options.check === undefined ? {} : { check: options.check }),
});

/** The token response fields an app reads by default: the access token. */
const accessTokenResponse = {
  type: "object",
  properties: { access_token: { type: "string" } },
  required: ["access_token"],
} as const;

export interface OAuth2Options {
  readonly name: string;
  /** An issuer whose endpoints Executor discovers (RFC 8414), registering its own client where the service allows. */
  readonly discover?: string;
  readonly authorizationUrl?: string;
  readonly tokenUrl?: string;
  readonly revocationUrl?: string;
  readonly scopes?: ReadonlyArray<string>;
  /** Service-defined parameters for the authorization request, e.g. Google's `{ access_type: "offline" }`. */
  readonly authorizationParams?: Readonly<Record<string, string>>;
  /** `false` for a service that refuses PKCE. Requires a secret `tokenEndpointAuthMethod`. */
  readonly pkce?: false;
  /** How the client authenticates at the token endpoint. Default `none` (a public client with PKCE). */
  readonly tokenEndpointAuthMethod?:
    | "none"
    | "client_secret_post"
    | "client_secret_basic"
    | "client_secret_basic_raw";
  /** The RFC 8707 resource indicator. Omitted uses discovery; `null` sends none. */
  readonly resource?: string | null;
  /** Joins requested scopes, e.g. Linear's `","`. Default a space. */
  readonly scopeSeparator?: string;
  /** How token requests are encoded. Default `"form"`; Atlassian, ClickUp and Notion need `"json"`. */
  readonly tokenRequestFormat?: "form" | "json";
  /** Where the grant sits in the token response, e.g. Slack's user token under `{ path: "authed_user" }`. */
  readonly tokenResponse?: { readonly path: string };
  /** With declared endpoints: the RFC 8414 issuer, checked against the callback's `iss`. */
  readonly issuer?: string;
  /** With `discover`: fetch this exact metadata document and check its issuer. */
  readonly authorizationServerMetadataUrl?: string;
  /**
   * `"client_credentials"` for a machine credential: no person signs in, the app's client gets a
   * token itself. Needs a secret `tokenEndpointAuthMethod`. Default the authorization code grant.
   */
  readonly grant?: "authorization_code" | "client_credentials";
  /** Markdown the connect form shows where a person enters an OAuth client: where to create one, what to choose. */
  readonly clientGuide?: string;
  readonly hosts?: ReadonlyArray<string>;
  readonly check?: Check;
  /** The sign-in method's name. Default `oauth`. */
  readonly method?: string;
}

/** A provider people link by signing in with OAuth 2. */
export const oauth2 = (options: OAuth2Options): Provider => {
  const { name, hosts, check, method, ...config } = options;
  const auth: OAuth2Method = {
    type: "oauth2",
    ...Object.fromEntries(Object.entries(config).filter(([, value]) => value !== undefined)),
    response: accessTokenResponse,
  };
  return make({
    name,
    auth: { [method ?? "oauth"]: auth },
    ...(hosts === undefined ? {} : { hosts }),
    ...(check === undefined ? {} : { check }),
  });
};

export interface ApiKeyField {
  /** Shown to people: "API key". */
  readonly label: string;
  readonly description?: string;
  /** Not secret: forms show it. Default `false`. */
  readonly plain?: boolean;
  /** May be left empty. Default `false`. */
  readonly optional?: boolean;
}

export interface ApiKeyOptions {
  readonly name: string;
  /** Shown to people: "API key". */
  readonly label: string;
  /** Markdown shown above the fields: where to create the key. */
  readonly guide?: string;
  /** The values a person enters. Default: one secret field, `api_key`. */
  readonly fields?: Readonly<Record<string, ApiKeyField>>;
  readonly hosts?: ReadonlyArray<string>;
  readonly check?: Check;
  /** The sign-in method's name. Default `key`. */
  readonly method?: string;
}

/** A provider people link by pasting an API key (or several values). */
export const apiKey = (options: ApiKeyOptions): Provider => {
  const fields = options.fields ?? { api_key: { label: options.label } };
  const names = Object.keys(fields).sort();
  const plain = names.filter((field) => fields[field]?.plain === true);
  const auth: SecretsMethod = {
    type: "secrets",
    label: options.label,
    ...(options.guide === undefined ? {} : { guide: options.guide }),
    fields: {
      type: "object",
      properties: Object.fromEntries(
        names.map((field) => {
          const spec = fields[field]!;
          return [
            field,
            {
              type: "string",
              title: spec.label,
              ...(spec.description === undefined ? {} : { description: spec.description }),
            },
          ];
        }),
      ),
      required: names.filter((field) => fields[field]?.optional !== true),
    },
    ...(plain.length === 0 ? {} : { plain }),
  };
  return make({
    name: options.name,
    auth: { [options.method ?? "key"]: auth },
    ...(options.hosts === undefined ? {} : { hosts: options.hosts }),
    ...(options.check === undefined ? {} : { check: options.check }),
  });
};
