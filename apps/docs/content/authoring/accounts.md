---
title: Accounts and providers
description: "Declare providers, user and app account requirements, credential placements, account health checks, and setup help in an Executor app."
slug: "/build/accounts"
---

An Executor app requests credentials with `defineProvider` and lists requirements under `user.accounts` or `app.accounts` in `defineApp`. Providers declare `secrets` or `oauth2` methods, allowed `hosts`, outbound `request` placements, a `health` check, and Markdown setup help (`guide`, `clientGuide`, field `description`). This works on **Local**, **Self-host**, and **Cloud**.

Declare a host allowlist and explicit `request` placements. Compatible app builds receive opaque handles for eligible secret strings when the resolved provider has an allowlist.

**Prerequisites and permissions:** a deployable app ([Build an app](/docs/build)). On **Cloud** and **Self-host**, members with app use access can maintain their own links under the connection policy. Linking an account for everyone requires app management.

**You'll know it worked when…** connecting an account on the **Accounts** tab passes your `health` check and a tool call reaches the upstream API.

## How to use it

The provider code is the same across **Local**, **Self-host**, and **Cloud**.

### 1. Define a provider with `hosts` and `request`

Call `defineProvider({ name, hosts, auth, health })`:

- **`auth`** maps method names to `secrets({ label, guide?, fields, request? })` or `oauth2({ ..., clientGuide?, request? })`.
- **`hosts`** declares the host allowlist (exact hostnames, optional explicit ports, or single-level wildcards such as `["api.linear.app"]`). In compatible app builds, when the resolved provider has a host allowlist, eligible secret strings reach app code as opaque `exsec_` or `exsec2_` handles. The fetch proxy substitutes a recognized handle only after checking the issuing app, the effective allowed destination, and the handle's one-hour expiry. The saved account grant can narrow allowed hosts or keep them when a redeploy omits the declaration. Adding a host can require reconnecting the existing account.
- **`request`** constrains where the proxy inserts a placed secret using `bearer(token)`, `basic(user, pass)`, `header(name, value)`, `query(name, value)`, `base64(value)`, and the `t` template helper. Call `account.headers()` or `account.url(baseUrl)` inside your tools to render the declared placements. Placed handles require HTTPS (except permitted loopback HTTP), and the proxy handles credential-bearing redirects manually.
- Non-string primitives and fields marked `plain(string())` (non-secret config such as a base URL or workspace subdomain) or `raw(string())` (a secret app code must inspect directly, such as an HMAC signing key) reach app code as readable values. Older protocols can also receive ordinary fields directly. Instance-managed OAuth uses separate sealing and supplies its own configured header and host limits.

### 2. Declare `user` vs `app` requirements

Pass requirements as the first argument to `defineApp`:

- **`user: { accounts: { github } }`** — each caller links their own account, read at `ctx.user.accounts.github`.
- **`app: { accounts: { service } }`** — an app manager links one shared account for the whole app, read at `ctx.app.accounts.service`. App-scoped schedules and app-account webhooks run without a user and use `app.accounts`.
- **`provider.many()`** — lets a caller link zero or more accounts of the same provider (for example multiple workspaces). In an async `defineApp` factory, combine them with `tools: await accountRouter(ctx.user?.accounts.linear ?? [], discover, { signal: ctx.signal })`, where `discover(account)` returns that account's router. Same-name tools are merged and accept `{ accountId, input }`. No linked accounts means no tools.

### 3. Add a `health` check

Add `health: async ({ account, fetch, signal, deadline }) => { ... }` to `defineProvider`. Make one safe authenticated read that verifies the account.

When the check passes, the form saves the account right away. Return `{ accountInfo: { displayName: name } }` to name the account the check signed in as; the form chooses `displayName`, then `username`, then `email`, and shows **Signed in as** followed by that name while it saves.

Throw a `ProviderError` or let `decodeJson` throw on a failed status. The form uses fixed messages for rejected credentials, missing permissions, and an unavailable service. A general failure shows **Couldn't verify these credentials** and may include more detail. Keep secrets out of error messages. For MCP servers, use `mcpHealth` from `apps/mcp`.

### 4. Write setup help

Add setup help alongside the provider's account fields and authorization methods.

- Put per-field instructions in top-level field options (`string({ title: "...", description: "..." })`), where `description` is Markdown.
- Add `guide` on a `secrets` method for ordered setup steps, prerequisites, or warnings shown above the form.
- Add `clientGuide` on an `oauth2` method for manual OAuth client entry. In browser redirect flows, Executor displays **Redirect URL** above your `clientGuide` (client-credentials and On-Behalf-Of flows show `clientGuide` without a redirect URL).

## Exchange a token on behalf of the caller

Use an On-Behalf-Of grant when a service issues its access tokens in exchange for a token the caller already holds, rather than through a sign-in page of its own. `oauth2(...)` supports two:

- **`grant: "token_exchange"`** (RFC 8693) sends the subject token as `subject_token`. It accepts optional `subjectTokenType` (defaults to the type of the token `subjectTokenField` names: `urn:ietf:params:oauth:token-type:access_token`, or `urn:ietf:params:oauth:token-type:id_token` for `"id_token"`), `requestedTokenType`, `audience`, and `resource`.
- **`grant: "jwt_bearer"`** (RFC 7523) sends the subject token as `assertion`. It accepts optional `requestedTokenUse: "on_behalf_of"`, which Microsoft Entra ID requires, and `resource`.

Both exchange a token from another connected OAuth account of the same person, the **subject account**, which the person picks in the connect form. Both need a client with a secret (`tokenEndpointAuthMethod`). Optional **`subjectTokenField`** says which of the subject account's tokens is exchanged: `"access_token"` (the default) or `"id_token"`.

- Picking or changing the subject account must be done from a signed-in browser, on the form that shows the token endpoint, because it sends that account's token to this service. So must reconnecting after anything about the exchange changes: the token endpoint, the client, `scopes`, `audience`, `resource`, the `grant`, `subjectTokenField`, `subjectTokenType`, `requestedTokenType` or `requestedTokenUse`. A reconnect that changes none of these needs no browser, and renewals are never affected.
- On Cloud and self-hosted instances, declare these methods under `user.accounts`; they cannot be linked to an `app.accounts` requirement.
- The subject account cannot be deleted while another account exchanges its token.
- `subjectTokenField: "id_token"` needs the subject account's method to request the `openid` scope and a refresh token, and its service to return an ID token each time it refreshes. Executor keeps no ID token until such a method connects: connecting renews the subject account once and fails if that renewal returns no ID token. While such an account stays connected, Executor keeps the ID token each refresh of the subject account returns, encrypted and never among the fields a tool reads; once none is, the subject account's next refresh keeps none. When a refresh returns none, the account that exchanges it stops working until a later refresh of the subject account returns one; it then recovers on its own.

The connect form asks for the OAuth client and shows `clientGuide`; there is no sign-in page to visit, so it shows no redirect URL. The client is saved like any other OAuth client: later connections to the same service offer it, and on Cloud and self-hosted instances an administrator registers it once under **OAuth clients** so that members connect without its secret. Tools read the exchanged token like any other OAuth account's, and need no renewal logic. Executor uses an exchanged access token for at most one hour, or until its `expires_in` if that is sooner, and renews it then or when the service rejects it. If the exchange returned a refresh token, Executor renews with it first, and exchanges the subject account's token again once that refresh token ends; with no refresh token, it exchanges again each time. When the service refuses a subject account's token, Executor renews that account once and exchanges again; if the service refuses that token too, the dependent account asks to be reconnected (so after fixing the subject account, both accounts need to be reconnected). Subject tokens, refresh tokens, and client secrets never reach app code.

For Microsoft Entra ID, the subject token's `aud` claim must name the app registration that performs the exchange, so the subject account has to sign in to that same registration.

## Example

Save this as `index.ts` beside the pinned `package.json` from [Build an app](/docs/build), deploy the app, and connect a Linear personal API key that has access to the `viewer` query. Linear's GraphQL API expects `Authorization: <API_KEY>` (without a `Bearer` prefix) for personal API keys.

```ts index.ts
import {
  decodeJson,
  defineApp,
  defineProvider,
  header,
  object,
  plain,
  ProviderError,
  query,
  router,
  secrets,
  string,
  type QueryContext,
} from "apps";

const linear = defineProvider({
  name: "Linear",
  hosts: ["api.linear.app"],
  auth: {
    apiKey: secrets({
      label: "Personal API key",
      guide: `
        1. Open [Linear Security & access](https://linear.app/settings/account/security).
        2. Create a personal API key and paste it below.
      `,
      fields: object({
        apiKey: string({ description: "Personal API key starting with `lin_api_`." }),
        teamKey: plain(
          string({ description: "Optional default team key, such as `ENG`." }),
        ).optional(),
      }),
      request: ({ apiKey }) => [header("Authorization", apiKey)],
    }),
  },
  health: async ({ account, fetch, signal }) => {
    const res = await fetch("https://api.linear.app/graphql", {
      method: "POST",
      headers: {
        ...account.headers(),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query: "{ viewer { id } }" }),
      signal,
    });
    if (res.status === 401 || res.status === 403) {
      throw new ProviderError({
        reason: res.status === 401 ? "unauthorized" : "rejected",
        status: res.status,
      });
    }
    if (!res.ok) {
      throw new ProviderError({ reason: "unavailable", status: res.status });
    }
    await decodeJson(res, object({ data: object({ viewer: object({ id: string() }) }) }));
  },
});

const requirements = { user: { accounts: { linear } } };

const viewer = query(
  {
    description: "Return the signed-in Linear viewer",
    input: object({}),
    output: object({ id: string(), name: string() }),
  },
  async ({ fetch, signal, user }: QueryContext<typeof requirements>) => {
    const res = await fetch("https://api.linear.app/graphql", {
      method: "POST",
      headers: {
        ...user.accounts.linear.headers(),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query: "{ viewer { id name } }" }),
      signal,
    });
    const body = await decodeJson(
      res,
      object({ data: object({ viewer: object({ id: string(), name: string() }) }) }),
    );
    return body.data.viewer;
  },
);

export default defineApp(requirements, { tools: router({ viewer }) });
```

## Limits

- **Setup help limits:** `guide` and `clientGuide` allow at most 4,000 characters, and each visible top-level account-field `description` allows at most 1,000 characters. Links must be absolute `https:` URLs; HTML tags and Markdown images are rejected. Common leading indentation is stripped automatically.
- **Request body inspection and response masking:** outbound JSON, form, and text request bodies are inspected up to 1 MiB; larger or unsupported bodies pass through without credential substitution. After substitution, the fetch proxy masks matching credential values in response headers and supported text, JSON, or form bodies up to 1 MiB; event streams, oversized or unsupported bodies, and unrecognized transformations can pass through. Ordinary `fetch` follows the deployment's own network policy, and ordinary transport failures become `NetworkUnreachable`. Place credentials in declared headers or query parameters via `request`, and choose upstream hosts you trust.
- **Health check deadline:** Executor passes a `deadline` timestamp on `AccountCheckContext`. Pass `signal` to every `fetch` call and return or throw before `deadline` to supply your own result; otherwise Executor may report a timeout.
- **Account ownership and isolation:** on **Cloud** and **Self-host**, personal account management checks who connected the account, including for admins. An app-wide `app.accounts` link lets authorized callers use the shared account through app tools.

## Related

- [Build an app](/docs/build)
- [Import MCP, OpenAPI, and GraphQL](/docs/build/import)
- [Connect an account](/docs/connect-an-account)
- [Providers and accounts](/docs/concepts/providers-and-accounts)
