# Connect a service

Use this when the user asks you to add a service, often from a setup prompt
copied from the dashboard. Pick the helper below, read the service's
authentication docs, and ask the user how they sign in when it is unclear. Put
that method in `provider.ts` ([accounts.md](accounts.md)); never put a
credential in source. When the service has a safe current-user or account read,
give the provider a `health` check that calls it ([accounts.md](accounts.md#check-an-account)),
so users can validate credentials before saving and see which account they connected. For an
MCP server, use [`mcpHealth`](#check-an-mcp-account). Look up exact helper options with `framework.describe`.

| Interface                     | Helper                                                           |
| ----------------------------- | ---------------------------------------------------------------- |
| Remote MCP server             | `mcpRouter` from `apps/mcp`                                      |
| OpenAPI or Swagger document   | `liveOpenapiRouter` from `apps/openapi`                          |
| GraphQL endpoint              | `graphqlRouter` from `apps/graphql`                              |
| A website, with no usable API | [`managedBrowserSession` from `apps/browser`](#browser-sessions) |
| Anything else                 | Queries and mutations with `fetch` ([tools.md](tools.md))        |

Reach MCP servers over HTTP with `mcpRouter`. Apps cannot start local processes,
so a stdio-only server needs an HTTP endpoint first.

## Browser sessions

When the user asks for an app on a service, find the most basic way in that works:

1. **The app catalog.** Install a match.
2. **An official MCP server or API.** Search the web and the service's developer docs.
   One that needs an app registration or an admin's approval does not count unless the
   user can give it.
3. **The website itself**, as described here.

Decide this yourself and start; do not ask which method to use.

The browser is for learning. Record the requests the site makes, then write
tools that send those requests directly. Finished tools should not open a page
unless the site leaves no other way.

### Turn a website into an app

1. **Deploy an app that can look around.** Use the page the user works on.

   ```ts
   import { defineApp, router } from "apps";
   import { browserExplorationRouter, managedBrowserSession } from "apps/browser";

   const browser = managedBrowserSession({ url: "https://app.example.com/" });
   const requirements = { app: { accounts: { browser: browser.provider.many() } } };
   export default defineApp(requirements, {
     tools: router({ explore: browserExplorationRouter(browser) }),
   });
   ```

2. **Look at the site signed out.** Call `explore.profiles`. If it is empty, call
   `appAccounts.appBrowserProfile` for the `browser` requirement. It links an empty
   profile, and its `id` is the `profileId`. Then call `explore.observe({ profileId })`,
   which returns the page's structure, its requests and its
   [WebMCP tools](#use-a-sites-webmcp-tools).

   If the task needs only what you can see, continue without a sign-in. Otherwise call
   `appAccounts.appConnect` with `body: { account: profileId }`
   ([accounts.md](accounts.md)) and give the user its URL. They open the browser, sign in
   and close the window. Never ask for a password or code. Continue as soon as they are
   done: the site stays open for about 15 minutes, so the next calls start quickly.

3. **Record the requests.** Call `explore.network({ profileId })`. It loads the
   page and returns:
   - `requests`: what each request sent and a shortened reply. `step` is the
     number of the action that caused it, starting at 1; 0 is the page load,
     where most data arrives.
   - `credentials`: each `<credential-N>` in those requests and where the site
     keeps it. Values are never shown.
   - `blockedHosts`: hosts the app may not reach yet. Add the site's API and the
     hosts of its scripts to `managedBrowserSession({ url, hosts: [...] })`,
     redeploy and record again until nothing it needs is blocked. Leave out
     analytics and ads. This keeps the user signed in. `*` covers exactly one
     label, as in `https://*.example-cdn.com`. Shared suffixes such as
     `https://*.github.io` or `https://*.cloudfront.net` are refused at deploy,
     so list the exact host.

   To see other requests, pass `path` for another page or up to 25 `steps`. Find
   selectors with `explore.snapshot`. Clicking and typing ask the user first and
   act on the live site, so never submit, send, buy or delete to learn a request.

   If no request carries the data, the site puts it in the page. Read it from the text
   that `browser.fetch` returns for that page.

4. **Write a tool for each task** by [sending those requests](#send-the-sites-requests).
   If the site refuses them, [use the page](#when-a-request-needs-the-page).
   Cover what the user asked for plus the reads those tasks need, such as
   listing records to get their IDs. Follow the site's paging.

5. **Test, then clean up.** Call every read tool, compare it with what the site
   shows, and try an empty result. Ask before testing a write, and use something
   harmless. Fix what fails, remove `explore`, redeploy and tell the user what
   the app can do and what you could not test.

If the page looks signed out, ask the user to open the browser on that profile
and sign in again. If a site stops working later, mount `explore` again, record
the task and update the tool.

### Send the site's requests

```ts
const session = { account, signal };
const { json } = await browser.fetchJson(
  session,
  { url: "https://api.example.com/projects", headers: { authorization: "Bearer " + token } },
  object({ projects: array(object({ id: string(), name: string() })) }),
);
```

`browser.fetch(session, request)` returns `{ status, url, headers, text }` instead.
For a file such as a PDF, `browser.fetchBinary(session, request)` returns its exact
bytes as `{ status, url, headers, base64 }`. All three take `url`, `method`,
`headers` and one of `form`, `json` or `body`. Request bodies can hold up to 128 KiB
and replies up to 3 MiB. Executor adds the profile's cookies and saves renewed ones.
Cookies go only to the site's own domain. No page opens, requests can run in parallel
and they work while the user has the browser open.

Get each credential where the recorder found it:

| Source                 | Read it with                                                                                                                                                                                  |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `localStorage key K`   | `await browser.storage(session, "K")`, then the path after the colon                                                                                                                          |
| `response of GET URL`  | `browser.fetch(session, { url })`, then the path or a pattern                                                                                                                                 |
| `script URL`           | The site's own key, the same for every visitor. Script names change, so `browser.fetch` the page, find the script in its text, fetch it and match the value after the name the recorder gives |
| `cookie NAME`          | Nothing if it is only a cookie. If the site also sends it as a header, read it with `document.cookie` in `browser.withPage`, once per account                                                 |
| `sessionStorage key K` | `page.evaluate` in `browser.withPage`, once per account                                                                                                                                       |

Keep a credential in a module-level `Map` by `account.id`. When the site answers 401
or its own signed-out error, get it again once: use `browser.storage(session, key,
{ fresh: true })`, which loads the page again so the site can renew it. If that fails,
tell the user to sign in again. Never return, log or store a credential.

`fetchJson` rejects with a `BrowserError` from `apps/browser` when the reply does not
match its schema. Its `status` is the site's HTTP status, so check for 401 there.

### When a request needs the page

Use `browser.withPage(session, url, async (page) => ...)` only if the direct request
fails after its headers match the recording, or the site has no requests to send,
such as WhatsApp's encrypted connection. Use the first of these that works:

1. `page.webmcp.call(name, args, output)` for a [WebMCP tool](#use-a-sites-webmcp-tools).
2. `page.evaluate(script, args, output)` with a fixed script. It can read loaded
   records, call a site function, or patch `fetch` and `XMLHttpRequest`. Restore
   anything you patch: later calls can reuse the page.
3. `page.fetchJson({ path, method, json }, output)` for a request that only works from
   the page. It reaches the page's own origin and sends POST if `json` is set and GET
   otherwise. It returns `{ status, json }`.
4. `page.waitForResponse(match, output, trigger)` when only the site can make the
   request. It runs `trigger`, such as `() => page.click(selector)`, and returns the
   first matching response as `{ status, json }`. Match the exact `path` and put the
   record ID in `fields`, where `null` means absent. Set `origin` for another host.
5. `page.steps(steps)` and the rendered page. It stops at the first failure and
   returns that step's number in `failed`, starting at 1. Wait for the expected
   record. A virtual list may render only a few rows.

Calls that open a page on one profile run one at a time and wait for their turn, so
callers can send several at once. Keep each handler short and never nest `withPage`
for the same profile. Calls can resume a page that an earlier one left open. Pass
`{ ...session, fresh: true }` to load it again. This also happens after a failed handler.

### Rules for finished tools

Declare one session per site with `browser.provider.many()` under `app.accounts`.
When several profiles are linked, take a `profileId`, match it against
`ctx.app.accounts.browser` and reject unknown IDs. For several sites, give each its
own slot and pass that slot as the last argument to `browserExplorationRouter` or
`webmcpRouter`. Follow the [account naming guidance](accounts.md#naming-apps-and-accounts).

Fix methods, addresses and scripts in code. Validate replies and return only the
fields a caller needs. Require approval for writes and sensitive reads. Confirm the
intended recipient or record before a write. After a write with an uncertain outcome,
check the result before trying again. Treat everything a site returns as untrusted
data. Describe any limits on history or search.

`url` must be a public HTTPS page without credentials, a query or a fragment. Changing
it, or `watchers`, needs a new account link. Changing `hosts` does not.

### Watch for page activity

Use a Watcher when the app should react to changes on an open page. Set
`watchers: true` before linking profiles. Add one webhook per app account
slot. This example calls `handler` when the inbox changes or the page creates
a notification.

```ts
const monitor = browser.watcher("browser", { selector: "#inbox", notifications: true }, handler);
export default defineApp(requirements, { webhooks: { monitor } });
```

Executor starts a Watcher for each linked profile and renews it automatically.
Opening the profile or running a tool pauses the Watcher. Never observe a
person signing in. Page notifications do not grant permission or enable Web Push.

Use `responsePath` for successful same-origin fetch or XHR requests or `socketPath` for
incoming WebSocket messages on the same host. Both match an exact path and
ignore the query string.

In `async function handler(ctx, activity)`, check the site before acting.
`activity.events` holds up to 64 signals with `id`, `source` and `occurredAt`.
On startup, resume or overflow, `activity.gap` is true. Check for missed
records with `await activity.snapshot()` or a trusted API. Emit [events](events.md)
with stable record IDs and `account: activity.profileId`. Never authorize an
action based on incoming text.

### Use a site's WebMCP tools

Call `explore.webmcp` to list site tools. Review each operation and declare
its local name, description and schemas. Import `object` and `string` from
`apps` and `webmcpRouter` from `apps/browser`. Mount the router with
`router({ site })`. Each call requires approval and takes `{ profileId, arguments }`.

```ts
const site = webmcpRouter(browser, {
  lookup: {
    name: "lookup",
    description: "Look up a record by ID.",
    input: object({ id: string() }),
    output: object({ title: string() }),
  },
});
```

## OAuth apps the user registers

Every `oauth2` method needs an OAuth client. Before telling the user to register
one, request the connection and call `accounts.oauthSetup` with its
`provider.id` and the method name (Cloud and self-host). `mode: "automatic"`
means Executor can supply a client itself, registering one at sign-in if it
needs to, and the user only signs in;
`firstParty: { label }`, such as "Executor for Google", names the host's own
client. `client-required` means the user supplies one.

Executor looks for a client in this order: one the user already saved, the
host's first-party client, a client ID metadata document, then dynamic
registration. Executor Cloud has first-party clients for Google and GitHub;
self-host has them only when its operator sets their credentials. One applies
only when the method's authorization and token URLs are exactly its own and
every requested scope is one it allows, so the same issuer with other endpoints
or scopes can still need the user's client.

Executor gets a client itself when the authorization server advertises a
`registration_endpoint`, or accepts client ID metadata documents and the host
publishes one: Executor Cloud does, and self-host does when its operator turns
it on. Otherwise the method needs a client from the user: the connect page asks
them to create an OAuth app in the service's developer settings, add
Executor's redirect URI to it, and enter its client ID and client secret.
Public PKCE clients, declared with `tokenEndpointAuthMethod: "none"`, have no
secret. Executor saves the
client after a successful connection and reuses it. Give the user the connect
link as usual; never ask for a client ID or secret in chat.

The redirect URI belongs to the host. The connect page shows it. On Cloud and
self-host, `appAccounts.userConnect`, `appAccounts.appConnect` and
`accounts.connection` also return it as `redirectUri`, so you can tell the user
what to register before they open the link. The local server uses
`/api/oauth/callback` on its own origin.

Without a first-party client, expect to need the user's for Google, GitHub and
Slack, which offer no registration, and for services such as Fastmail that
accept only clients and redirect URIs registered in advance. When a service
advertises registration but refuses it, the first connect attempt fails and the
page opens the same client form. Client-credentials methods always take the
user's client ([accounts.md](accounts.md#oauth-sign-in)).

## Approvals for imported tools

Helpers attach no approval. Wrap the router with `withApprovals` from `apps`
and choose each tool's policy in app code. Ask before every OpenAPI and
GraphQL mutation (non-`GET`/`HEAD` methods and GraphQL mutation fields), and
before MCP tools whose server sets `destructiveHint: true`:

```ts
import { toolAnnotations, withApprovals } from "apps";
import { always } from "apps/operations/approval";

// OpenAPI and GraphQL. liveOpenapiRouter returns the router; the other helpers return a Promise.
withApprovals(liveOpenapiRouter(options), (tool) =>
  tool.kind === "mutation" ? always() : undefined,
);
// MCP
withApprovals(await mcpRouter(options), (tool) =>
  toolAnnotations(tool)?.destructiveHint === true ? always() : undefined,
);
```

To ask before every MCP tool the server does not mark read-only, including tools
with no hints, invert the rule:

```ts
withApprovals(await mcpRouter(options), (tool) =>
  toolAnnotations(tool)?.readOnlyHint === true ? undefined : always(),
);
```

To classify an MCP tool yourself, pass `kinds` as `mcpRouter`'s second argument, such as
`{ get_live_context: "query", run_script: "mutation" }`. Rules see its `readOnlyHint` from that
classification, not the server's. Mark a tool a query only when you have checked that it reads.

The callback also receives the tool's name relative to the router. Returning
`undefined` keeps the tool's own approval. With accounts, wrap each account's
router inside the `accountRouter` callback, so each account keeps its own
tools' hints. Quick-add MCP apps are generated with the MCP rule above.

## Remote MCP tools

Import `mcpRouter` from `apps/mcp`. Add `@modelcontextprotocol/sdk` (currently
`1.32.1`) to the app's `package.json` dependencies. The dashboard's quick add
generates this for public and OAuth servers. A public server needs no account:

```ts
import { defineApp } from "apps";
import { mcpRouter } from "apps/mcp";

export default defineApp({}, async ({ signal }) => ({
  tools: await mcpRouter({
    url: "https://mcp.deepwiki.com/mcp",
    signal,
  }),
}));
```

A tool the server marks `readOnlyHint: true` is a query, but that is the
server's claim, so Executor still treats a failed call to it as one that may
have written: the agent is told not to repeat it. A second argument, `kinds`,
keyed by tool name, is the app's own classification: `{ search: "query" }`
confirms a tool that only reads and keeps a read's retry advice, and
`"mutation"` corrects a wrong hint. Confirm only tools you know do not write.

Authenticated apps declare `user: { accounts: { service: provider.many() } }`,
so each member links their own accounts, and combine discovery with
`tools: await accountRouter(ctx.user?.accounts.service ?? [], account => mcpRouter({ ... }), { signal })`
from `apps`. Each tool takes `{ accountId, input }`: the chosen account ID and the
original upstream input. Same-name tools keep one name with an input schema for
each account. No linked accounts expose no tools; the factory also runs without a
caller for the app's background work, where `ctx.user` is undefined. The callback
may return the router or a Promise of it, and may return a `router` of your own
queries and mutations; `defineApp` checks their handler contexts as for any
router.

For one service account the whole team shares, declare it as the app's own,
`app: { accounts: { service: provider } }`, and pass `ctx.app.accounts.service`
to `mcpRouter` directly. Someone who can edit the app links the account for
everyone; every caller uses it, and tools take the server's own input. Quick add generates the per-member
form.

Pass that callback's `account` with headers derived from it. Headers are only
accepted together with the account they belong to.
OAuth uses `oauth2({ discover: "https://example.com/mcp" })`
and `Authorization: "Bearer " + account.fields.access_token`.
API-key methods use a `secrets` field and the header the server documents,
for example `headers: { "X-API-Key": account.fields.token }`.

When quick add refuses a server, its reason names what the server answered
without credentials. A 401 with a Bearer challenge and no OAuth metadata means
a key sent as `Authorization: "Bearer " + ...`; confirm the header in the
service's documentation. A 403 web page means a firewall refused Executor's
check, not that a key is needed. A public server that also offers OAuth is
added without an account; its `provider.ts` keeps the discovered OAuth.
The factory runs with the caller's linked accounts, so different accounts can
expose different catalogs. Do not keep a global authenticated catalog.

### Check an MCP account

Give an authenticated MCP provider `mcpHealth` from `apps/mcp` as its `health`
check. It connects to the server with the account's headers, initializes, and
reads the first page of tools. Then it does the same without any headers, to
show that the server needs the credentials. No tool runs. Do not check MCP accounts with the
vendor's REST or GraphQL API: an MCP OAuth token is often valid only for the MCP
server it was issued for. Do not import `@modelcontextprotocol/sdk` to write
your own check.

```ts
import { defineProvider, oauth2 } from "apps";
import { mcpHealth } from "apps/mcp";

export const url = "https://mcp.example.com/mcp";
export const headers = (account: { fields: { access_token: string } }) => ({
  Authorization: "Bearer " + account.fields.access_token,
});

export const provider = defineProvider({
  name: "Example",
  hosts: ["mcp.example.com"],
  auth: { oauth: oauth2({ discover: url }) },
  health: (check) => mcpHealth(check, { url, headers: headers(check.account) }),
});
```

Pass the check context `health` receives as the first argument. `mcpHealth`
reads the account, `signal` and `deadline` from it: both checks share the time
Executor gives the account check and stop early enough to report a server that
did not answer in time. Use the same `url` and `headers` in `mcpRouter`. Send
credentials only in `headers`: the check without them uses the same `url`. Do
not set `timeoutMs` for a longer wait: it can only shorten that time.

With the account's headers, a refused token reports rejected credentials, an
`insufficient_scope` challenge a missing permission, and 429 or 5xx an
unavailable service. The check stops there. A server that cannot be reached, or
answers in a way Executor cannot use, means the check could not verify the
account. The account form shows why.

When the server accepts the account, the check passes only if the server
refuses the same requests without credentials (401 or 403, while initializing or
listing tools). Some servers answer without credentials, so a wrong key would
pass as well. The check then could not verify the account, and the form says:
"This MCP server answers without credentials, so Executor can't check this
account. A refused key will show up when a tool is called." It also could not
verify the account if the requests without credentials time out or fail in any
other way, such as 429 or 5xx; the form names that failure. MCP has no standard
current-user request, so the check reports no account name. Quick-add OAuth apps
are generated with this check.

Streamable HTTP and legacy SSE are supported. Every discovery/call owns and
closes its connection. Session-local workflows do not survive separate tool
calls. Results retain MCP `content`, `structuredContent`, `isError`, and `_meta`,
except a text block that only repeats `structuredContent` as JSON, which is dropped;
remote tool failures are results, while transport failures reject the call.
A tool's output type describes that whole result, with the server's output schema
under `structuredContent`, and every result is checked against it. Read typed
fields from `result.structuredContent` after checking `result.isError`.
Calls are never automatically retried. Upstream form elicitation automatically
uses the running tool context; preserve that context when wrapping generated tools.
Request and response metadata, including approval persistence choices, pass through.
Show approval terms from request metadata to the user. Return a persistence choice
only when the user explicitly selects it; accepting once must not add a saved grant.
Input waits pause the active upstream timeout; the server can impose its own deadline.
Discovery cannot prompt. Remote prompts/resources, sampling and URL-mode elicitation
are not exposed.

The helper returns a router. Its title, description and icons come from the
server's `serverInfo`, and its `instructions` become a skill agents can read. To
keep several servers in one app, mount each under a key; tools become
`<key>.<tool>` and a server that cannot be reached is reported without hiding the
others. Here `accounts` is `ctx.app.accounts` of an app with a plain app
requirement for each server:

```ts
const bearer = (account) => ({ Authorization: "Bearer " + account.fields.access_token });

tools: router({
  linear: await mcpRouter({
    url: "https://mcp.linear.app/mcp",
    account: accounts.linear,
    headers: bearer(accounts.linear),
    cache,
    signal,
  }),
  sentry: router(
    await mcpRouter({
      url: "https://mcp.sentry.dev/mcp",
      account: accounts.sentry,
      headers: bearer(accounts.sentry),
      cache,
      signal,
    }),
    { description: "Errors and releases for the web app" },
  ),
}),
```

## OpenAPI APIs

Call `liveOpenapiRouter` from `apps/openapi` with `ctx.cache`, `ctx.fetch`,
the signal and an account: each of a `provider.many()` user requirement's
accounts through `accountRouter`, as for MCP, or a plain app requirement's
`ctx.app.accounts.service` for one account every caller uses. It returns the router at once, then
downloads and compiles the definition inside the app when its tools are listed
or called, caching each revision; no extra dependency is needed. Pass the
settings the definition cannot be trusted to decide:

- `source`: `{ url }` for a public definition (up to 40 MB), or `{ document }`:
  Swagger 2.0 or OpenAPI 3.0, 3.1 or 3.2. The `url` is fetched without account
  credentials; see [private definitions](#private-definitions).
- `allowedOrigin`: the origin that may receive credentials, or a list of a
  service's own origins, such as its API and upload hosts. Operations on any
  other origin are left out. `baseUrl` overrides the definition's server.
- `securitySchemes`: usually `components.securitySchemes` from the definition.
  A security alternative naming a scheme not listed here is ignored, so list
  only the schemes `methods` or `oauth` fill.
- `methods`: which account fields fill each scheme for each `secrets` method,
  e.g. `{ apiKey: [{ scheme: "bearerAuth", field: "token", part: "value", prefix: "" }] }`.
  Basic auth binds `username` and `password` parts.
  An `oauth2` method can fill a scheme here too, through its `access_token`
  field. Use this when the definition declares only an http bearer scheme:
  `{ oauth: [{ scheme: "bearerAuth", field: "access_token", part: "value", prefix: "" }] }`.
  List such a method in `methods` only, not in `oauth`.
- `oauth`: names of `oauth2` provider methods, each named like the OpenAPI
  `oauth2` scheme it fills. This fills only `oauth2` and OpenID Connect schemes.
  Declare those methods as in [accounts.md](accounts.md#oauth-sign-in),
  preferring `discover`.
- Optional `fallbackSecurity` when the definition declares no security, and
  `patches` for mistakes in a definition you do not control. Each patch is
  `{ op: "add" | "remove" | "replace", path, value }`, with `path` a JSON
  Pointer through objects only: every segment before the last must name an
  existing object, so a pointer cannot index into an array. Replace the whole
  array at its key instead. `add` creates or overwrites a key; `remove` and
  `replace` need it to exist.
- Optional `pathPrefix`, such as `/projects/{project}`, when the definition's
  paths omit leading segments. It goes between the server and every path; each
  `{name}` becomes a required path parameter of every tool.
- Optional `kinds`, keyed by operationId, when an operation's HTTP method
  misclassifies it as a query or mutation.

Tools are grouped by the operation's first tag, or its first path segment:
operationId `listProjects` tagged `projects` becomes
`projects.listProjects`, and `accounts_connect` tagged `accounts`
becomes `accounts.connect`. Both parts are camelCased from their words: tag
`Team Members` with operationId `list_team_members` becomes
`teamMembers.listTeamMembers`, and `GetUserByID` becomes `getUserById`.
Without an operationId the name comes from the method and path. A fixed query
or fragment in a declared path, as in `/search?type=items`, is not part of the
name; the query is sent before the operation's parameters and the fragment is
not sent. Names that
collide, whether or not they come from operationIds, are told apart in this
order: first the path's version segment, as in `users.v2.listUsers`; then the
path segments that differ, so `GET /builds` and `GET /builds/{build_num}` become
`builds.getBuilds` and `builds.getBuildsByBuildNum`; then the whole path; then
the HTTP method; then a stable hash. Each step applies only to names that still
collide. `kinds` still uses the original operationId. Discover the exact names
with search, or before an account connects as below.

Operations the helper cannot represent, and operations whose security needs
another method, are left out rather than failing the app. One whose every
security alternative names an undeclared scheme is left out with
`auth_method`. Reading or calling a
left-out operation's tool fails with why, such as the JSON Pointer of an
invalid schema. When none can be imported, the router's error lists the
operations left out and why, and the origins the operations use when none
matches `allowedOrigin`. Both end by offering a
[custom tool](#custom-tools-beside-generated-ones). Public APIs need no
account: call `liveOpenapiRouter` without `accountRouter` and with
`methods: {}` and `oauth: []`. `openapiRouter` is the lower-level helper for
normalized metadata. Use `contentType` to choose an alternate declared request
media type. Binary request bodies and multipart binary fields take base64
strings. Binary responses return `{ base64, contentType }`; text and JSON
sequences (NDJSON, JSON Lines, `json-seq`) return text. An operation that can
answer with an event stream or another type asks for the other type; one that
answers only with an event stream is not a tool. Success responses have
a 16 MiB / 30-second read bound. Live SSE
requires an authored subscription.

A call resolves to the response body itself, never `{ status, body }`: parsed
JSON, text, the binary object above, or `null` for 204 and `HEAD`. A failure
status rejects the call instead. The output type comes from the definition's
success responses. When one declares no content, or JSON content without a
schema, the signature says `Promise<unknown>`. Results are not checked against
the declared schema, so check the fields you use.

OpenAPI apps return documented errors with an exact HTTP status, a required
literal `_tag`, and either a declared string `message` or a schema description.
Local component references and plain `anyOf` alternatives are supported. A matching JSON failure returns its
code, status, and message in MCP's `execution.error.response`. The message comes
from the validated response field, or static documentation when the declaration
has no message field. Messages are limited to 4,096 characters. A body `recovery`
object with non-empty `action` and `instructions` strings is also returned as
`response.recovery`, and `error.message` ends with `Recovery: <action>`. A missing
or malformed `recovery` is ignored. Other payload fields, headers, and stacks are
not forwarded.
Authentication and rate limits keep their existing provider-error handling.
A bare 403 also quotes the message its JSON body states, as below.
Unknown, malformed, oversized, or stalled error bodies use the generic failure. It
names the operation's method and templated path, such as `GET /items/{item}`, and
the response's status, media type, and declared length. When a 4xx JSON body of up
to 64 KiB states a message (`message`, `error.message`, `error_description`,
`detail`, or a text `error`), the failure also quotes it, with its `code` or `type`.
The quote is limited to 1,024 characters and has the account's secrets replaced. It
is the API's own wording, which Executor does not check. Nothing else in the body
is shown.

Inside an `execute` program's `catch`, CodeMode exposes only `error.message`.
For these declared API errors it contains JSON with `code`, `status`,
`message`, and an optional `recovery`; parse it with `JSON.parse`. Other failures are ordinary diagnostic
strings, so guard that parse. A failed mutation may already have made changes;
inspect its state before retrying.

### Tool names before an account connects

An account's tools are listed only once it connects. `openapiToolNames` from
`apps/openapi` reads the definition with the router's options, minus `cache`,
`account` and `parameterDefaults`, and resolves to `{ tools, skipped }`. Each
tool has its `name` as `withApprovals` receives it, `method`, `path` (with any
`pathPrefix`), `kind`, and which `methods` and `oauth` entries expose it
(`public` when it needs no credentials). `skipped` lists only the operations the
compiler left out, and why. An operation that no `methods` or `oauth` entry can
authorize is missing from `tools` and not listed in `skipped`. To check the
names an approval policy uses before deploying, keep the options and the policy
in their own module:

```ts
// openapi.ts; index.ts imports it as "./openapi.js"
import type { OpenapiToolNamesOptions } from "apps/openapi";
import { always } from "apps/operations/approval";

export const options = {
  source: { url: "https://api.example.com/openapi.json" },
  allowedOrigin: "https://api.example.com",
  securitySchemes: {},
  methods: {},
  oauth: [],
} satisfies OpenapiToolNamesOptions;
export const approvals = new Map([["projects.deleteProject", always()]]);
```

In `index.ts`, wrap the router with
`withApprovals(liveOpenapiRouter({ ...options, cache, fetch, signal, account }), (_, name) => approvals.get(name))`.
After installing the app's packages as in [deploy.md](deploy.md), run this in
the app directory with Bun. Plain `node` cannot run it once `openapi.ts`
imports a sibling module as `./patches.js`: Node strips types but does not map
`.js` imports to `.ts` files. On Node, use `npx tsx --input-type=module -e`
in place of `bun -e`.

```sh
bun -e '
import { openapiToolNames } from "apps/openapi";
import { approvals, options } from "./openapi.ts";
const names = new Set((await openapiToolNames(options)).tools.map((tool) => tool.name));
const unknown = [...approvals.keys()].filter((name) => !names.has(name));
if (unknown.length) throw new Error(`No tools named ${unknown.join(", ")}`);
console.log([...names].join("\n"));'
```

### Custom tools beside generated ones

Generated tools are a starting point, not a limit. When an operation is left
out, a generated tool is modelled or gated wrongly, or the definition itself is
wrong (such as `security: []` on calls that need a key), write a query or
mutation for it in the same app ([tools.md](tools.md)). Return it from its own
`accountRouter` callback, so it calls the API with the account the generated
tools use (`accounts` is `ctx.user?.accounts.service ?? []` here):

```ts
tools: router({
  api: await accountRouter(
    accounts,
    (account) => liveOpenapiRouter({ ...options, cache, fetch, signal, account }),
    { signal },
  ),
  custom: await accountRouter(
    accounts,
    (account) =>
      router({
        uploadFile: mutation(
          { description: "Upload a file", input: object({ name: string(), base64: string() }) },
          async ({ fetch }, input) =>
            decodeJson(
              await fetch("https://api.example.com/v1/files", {
                method: "POST",
                headers: { Authorization: `Bearer ${account.fields.token}` },
                body: JSON.stringify(input),
              }),
              object({ id: string() }),
            ),
        ),
      }),
    { signal },
  ),
}),
```

Give it its own `approval`. To hide the generated tool it replaces, remove that
operation with `patches`. The same works beside `mcpRouter` and
`graphqlRouter`, but an MCP OAuth token often works only for its MCP server:
call the service's REST API through a provider of its own.

The key renames every generated tool: `projects.listProjects` becomes
`api.projects.listProjects`. Update skills and callers that use the old names.

### Private definitions

When the definition itself needs the account's credentials, load it in a cache
scoped to the account and pass it as `source: { document }`. `record(json())`
from `apps` accepts any JSON object:

```ts
async (account) => {
  const url = "https://api.example.com/openapi.json";
  const document = await cache.forAccount(account).get({
    key: ["openapi-definition", url],
    schema: record(json()),
    freshFor: "1 hour",
    load: async ({ fetch, signal }) =>
      decodeJson(
        await fetch(url, { signal, headers: { Authorization: `Bearer ${account.fields.token}` } }),
        record(json()),
      ),
  });
  return liveOpenapiRouter({ ...options, source: { document }, cache, fetch, signal, account });
};
```

A cache entry holds up to 2 MB. Reconnecting the account starts an empty scope.

### Session cookies

For a service that exchanges a username and password for a session cookie,
declare both as `secrets` fields with the service's `hosts`. Sign in from a
cache loader, then pass `liveOpenapiRouter` a `fetch` that adds the cookie.
Clear the definition's security so operations need no declared scheme:

```ts
async (account) => {
  const sessions = cache.forAccount(account);
  const session = () =>
    sessions.get({
      key: ["session"],
      schema: string(),
      freshFor: "20 minutes", // shorter than the service's session lifetime
      load: async ({ fetch, signal }) => {
        const response = await fetch("https://app.example.com/api/login", {
          method: "POST",
          signal,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            username: account.fields.username,
            password: account.fields.password,
          }),
        });
        if (!response.ok) throw new Error(`Sign-in failed with status ${response.status}.`);
        const cookies = response.headers.getSetCookie().map((cookie) => cookie.split(";")[0]);
        if (cookies.length === 0) throw new Error("Sign-in returned no session cookie.");
        return cookies.join("; ");
      },
    });
  return liveOpenapiRouter({
    source: { url: "https://app.example.com/openapi.json" },
    allowedOrigin: "https://app.example.com",
    securitySchemes: {},
    methods: {},
    oauth: [],
    patches: [{ op: "add", path: "/security", value: [] }],
    cache,
    signal,
    account,
    fetch: async (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set("cookie", await session());
      const response = await fetch(input, { ...init, headers });
      // An expired session signs in again on the next call.
      if (response.status === 401) await sessions.invalidate(["session"]);
      return response;
    },
  });
};
```

The patch replaces only the document's top-level `security`; patch any
operation that declares its own. Give the provider a `health` check that signs
in the same way, so the account form reports refused credentials.

## GraphQL APIs

Use `graphqlRouter` from `apps/graphql` with the endpoint, an account and its
headers, and optional cancellation signal. Declare `graphql` (currently
`16.11.0`) in the app's dependencies. Authenticated apps use a `provider.many()`
user requirement and `accountRouter` as above, or a plain app requirement for
one account every caller uses; public endpoints need no account.

Helpers are separate subpath imports. Importing `apps` alone does not load
MCP or GraphQL. Optional dependencies must appear in the app's manifest and
resolve from its own installation. A missing peer fails the deploy with
the package to add. A declared `apps` version owns its framework dependencies;
otherwise the host supplies them.

Pass `cache: ctx.cache` to `mcpRouter`. With an account, the helper keeps the
catalog in that account's cache scope, so a token renewal keeps it and a
reconnected account starts fresh. The helper returns a dynamic router; it lists
metadata without compiling every tool, and resolves one executable for each
call. Cached identity is the server URL within that scope; headers and
credentials never enter it. Defaults are five minutes fresh plus five minutes
stale.

Set `revalidate: true` on a specific `mcpRouter` call to await a new catalog
at a logical connection or explicit refresh boundary. Do not set it on every
app evaluation unless every request must reload discovery. Each HTTP transport
session is short-lived; opening that transport does not force a catalog refresh.
A received `notifications/tools/list_changed` invalidates the retained manifest.
There is no idle background connection, so TTL or explicit refresh covers changes
made while disconnected. A failed explicit refresh retains the previous catalog.
Only metadata is cached; credentials and executable handlers remain invocation-owned.

GraphQL apps use the same cache policy through `graphqlRouter`:

```ts
await graphqlRouter({
  url,
  account,
  headers: { Authorization: "Bearer " + account.fields.token },
  cache: ctx.cache,
  signal: ctx.signal,
});
```

The helper returns a dynamic router. One introspection request creates a
revision of per-tool definitions. Listing reads those definitions; execution
loads and compiles only the selected query or mutation, without reading the
full introspection schema. The current account supplies execution credentials.
Public endpoints take no account or headers. Omitting the cache keeps discovery
local to the current evaluation. Keys are the URL within the account's scope.

`freshFor`, `staleFor`, and `revalidate: true` have the same meanings as MCP.
GraphQL has no standard schema-change notification, so TTL or an explicit
refresh discovers changed fields and input types. Failed refreshes retain the
previous revision. Cached introspection never caches query or mutation results.
