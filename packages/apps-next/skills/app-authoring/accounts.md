# Linked accounts and settings

Executor stores each linked account's grant, renews it, and hands the app a
fresh token. The app never sees a refresh token, nor (with one exception below) a client secret. Whose
account it uses is always said in the code.

Send requests with the account's `http`, and never return, log or store a token.

## What only a person can do

Two steps are a person's: no tool takes a setting's value or a credential, by
design.

- **Setting a setting's value:** the app's Settings shows each declared
  setting as a field. Only someone who manages the app sets them.
- **Linking an account,** an OAuth sign-in or an API key pasted in. Each member
  links their own `user` accounts; an admin links `app` accounts.

So hand these over with a link. A call that needs one answers with it: a
missing setting names the settings page, and an unlinked account fails with
`NotLinked` naming the page ("Link it at http://…/org/<org>/apps/<app>").
You can also ask for an account's link before anything fails:
`tools.executor.appAccounts.userConnect({ path: { app, requirement: "gmail" },
body: {} })`, with the name it is declared under, answers a page where the
person links their own; it works for 30 minutes. On a hosted Executor `path` also
takes the `organization`. `appConnect` does the same for
an `app` account, and `userList` and `appList` give the ones already linked.
There's no way yet for an owner to see from a tool which members have linked
theirs.

**What an agent sees before a member links.** Until a member has linked a `user`
account, the tools of every part whose `http` reads it (Remote MCP, OpenAPI,
GraphQL) are not listed for that member. In their place the app lists one tool,
`connect` (`tools.<slug>.connect`).

- **Its description:** which account, what linking unlocks, and that it returns a
  secure link. With several accounts unlinked it takes `{ account }`, limited to
  the ones not yet linked.
- **Calling it** answers the link. No credential passes through the call.
- **Once the member links,** their next search lists the real tools and no
  `connect`.
- **Tools that need no account** are listed beside it as before.
- **A call by exact name** to a tool that's hidden still answers `NotLinked` with
  the link.
- **The app's own tool named `connect`** is held back while a member has an
  account unlinked, and a deploy warns about it (`ConnectReserved`).

## Declare them

`user` accounts are each member's own; `app` accounts are linked once, by an
admin, for everyone. A provider comes from `apps/providers/*` (`google` has
Gmail and Google Calendar, and there are `github`, `slack`, `openai` and
`anthropic`) or is made with `Provider.oauth2` or `Provider.apiKey`. Settings are
declared beside them, so Executor can ask a person for them on the app's page.

**`hosts` lists every host the account's `http` may call.** Each is an exact
name (`api.example.com`), a name with its port when the address has one
(`127.0.0.1:4000`: without the port it doesn't match), or `*.example.com` for
one level of subdomain. A request to any other host fails before it is sent;
the call's trace names the host (deploy.md, "Finding out why something failed").

<!-- sample: samples/accounts.ts#declare -->

```ts
// `user`: each member links their own. `app`: an admin links one for everyone.
export const accounts = Accounts.declare({
  user: { gmail: Gmail },
  app: { slack: Provider.apiKey({ name: "Slack", label: "Bot token", hosts: ["slack.com"] }) },
});

export const settings = Settings.declare({
  DIGEST_CHANNEL: Settings.text("Slack channel for the digest", { default: "#general" }),
  SIGNING_SECRET: Settings.secret("Webhook signing secret"),
});
```

<!-- /sample -->

Read a setting with Effect's own `Config` (`Config.String("DIGEST_CHANNEL")`),
or as `settings.DIGEST_CHANNEL`; a secret comes back `Redacted`. Values are read
when the app starts, and Executor restarts it when one changes. A
setting with no value yet leaves the app "needs setup", whenever it is read
(deploy.md).

Declaring is enough: `accounts`, `settings`, `hooks` and `Access.declare` need
not be exported. They register when their module loads, so the module must be
imported by the app's entry, directly or through another module. **A module
nothing imports never loads, and what it declares never takes effect, with no
error**: a hook that never runs, a public path that answers 401. A module
imported only for that is imported bare: `import "./hooks.ts"`.

A provider's endpoints and `hosts` are fixed when the app is deployed. To aim
an app at a stand-in service in a test deploy, keep the provider's base URL in
one module of its own and replace that module in the test deploy, the way
Executor's scenarios replace a `schedule.ts`.

Any built-in provider can be aimed at a stand-in the same way: keep its `name`
and `auth`, and give it the stand-in's `hosts` (and a `check` against the
stand-in, if it answers one):

```ts
import { Provider } from "apps";
import { GitHub as GitHubCom } from "apps/providers/github";
import { Effect, Schema } from "effect";
import { HttpClientResponse } from "effect/http";

export const GitHub = Provider.make({
  name: GitHubCom.description.name,
  auth: GitHubCom.description.auth,
  hosts: ["github.example.test"],
  check: (account) =>
    account.http.get("https://github.example.test/user").pipe(
      Effect.flatMap(Provider.checkStatus),
      Effect.flatMap(
        HttpClientResponse.schemaBodyJson(
          Schema.Struct({ id: Schema.Number, login: Schema.String }),
        ),
      ),
      Effect.map((user) => ({ externalId: String(user.id), username: user.login })),
    ),
});
```

Slack (`apps/providers/slack`) and OpenAI (`apps/providers/openai`) go the
same way. `OpenAI` there is an API-key provider (`apiKey`, or an `adminKey`,
each a single `token`); its `signedIn(account)` gives Effect's `OpenAiClient`
the account's `http`, so the token is sent and a refused one reported without
your code reading it. A person then links the stand-in's account with a token, as for the
real service.

The built-in Google providers ask for these scopes: `Gmail` for
`https://mail.google.com/` and `https://www.googleapis.com/auth/gmail.settings.basic`,
`GoogleCalendar` for `https://www.googleapis.com/auth/calendar`. Both discover
`https://accounts.google.com`. To aim one at another Google (an emulator or a
test server), build it from the built-in one's description and change only
where it lives:

```ts
import { Provider } from "apps";
import { GoogleCalendar as RealCalendar, Gmail as RealGmail } from "apps/providers/google";
import { Effect, Schema } from "effect";
import { HttpClientResponse } from "effect/http";

const base = "https://google.example.test"; // the other Google's issuer
export const Gmail = Provider.make({
  ...RealGmail.description,
  auth: { oauth: { ...RealGmail.description.auth["oauth"]!, discover: base } },
  hosts: ["google.example.test"],
  check: (account) =>
    account.http.get(`${base}/gmail/v1/users/me/profile`).pipe(
      Effect.flatMap(Provider.checkStatus),
      Effect.flatMap(
        HttpClientResponse.schemaBodyJson(Schema.Struct({ emailAddress: Schema.String })),
      ),
      Effect.map((me) => ({ externalId: me.emailAddress, email: me.emailAddress })),
    ),
});
export const GoogleCalendar = Provider.make({
  ...RealCalendar.description,
  auth: { oauth: { ...RealCalendar.description.auth["oauth"]!, discover: base } },
  hosts: ["google.example.test"],
  check: (account) =>
    account.http.get(`${base}/calendar/v3/users/me/calendarList/primary`).pipe(
      Effect.flatMap(Provider.checkStatus),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Struct({ id: Schema.String }))),
      Effect.map((calendar) => ({ externalId: calendar.id, email: calendar.id })),
    ),
});
```

`discover` takes the issuer's URL as a string. The issuer matters for the
OAuth client a person registers: a provider with `discover` has that URL as
its issuer, and a hand-declared one (`Provider.oauth2` with endpoints) has its
token URL's origin. A client registered under one issuer isn't found under the
other, and the link answers `OAuthClientNotFound` ("This OAuth client is not
available for this service").

## Check an account

A provider's `check` tells whether a linked account works and who it is. It
is a function on `Provider.oauth2`, `Provider.apiKey` and `Provider.make`:
`(account) => Effect<Identity, …, HttpClient>`, run with the account being
linked, its `http` sending the new credential.

<!-- sample: samples/check.ts#check -->

```ts
const Me = Schema.Struct({ id: Schema.String, name: Schema.String, email: Schema.String });

export const Notes = Provider.apiKey({
  name: "Notes",
  label: "API key",
  hosts: ["api.notes.example"],
  check: (account) =>
    account.http.get("https://api.notes.example/v1/me").pipe(
      // A reply other than 2xx fails the check with the kind its status means.
      Effect.flatMap(Provider.checkStatus),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(Me)),
      Effect.flatMap((me) =>
        me.email.endsWith("@example.com")
          ? Effect.succeed({ externalId: me.id, displayName: me.name, email: me.email })
          : Provider.fail("forbidden", "This key belongs to an account outside example.com."),
      ),
    ),
});
```

<!-- /sample -->

- **Succeeding** gives who the account is: any of `externalId`, `displayName`,
  `username`, `email`, `avatarUrl` and `profileUrl`. `externalId` is what link
  hooks and webhooks match the account by.
- **`Provider.fail(kind, message)`** fails the check. The message is what the
  person reads where they link and on the app's page. The kinds:
  - `unauthorized`: the service refused the credential;
  - `forbidden`: the credential works but may not do what the app needs;
  - `rate_limited`: the service is limiting requests;
  - `unavailable`: the service did not answer, or answered 408 or 5xx;
  - `rejected`: the service refused it for another reason.
- **`Provider.checkStatus(response)`** passes a 2xx reply on and fails any
  other with the kind its status means: 401 `unauthorized`; 429, or a 403 with
  `retry-after` or `x-ratelimit-remaining: 0`, `rate_limited`; a 403 whose
  `www-authenticate` names `insufficient_scope`, `forbidden`; any other 403,
  and any other status, `rejected`; 408 and 5xx `unavailable`.
- **`Provider.Unverified({ message })`**, or any other failure (an HTTP or
  decoding error), means the check could not tell. The account reads "Could
  not check: …" with the message; it is not counted as a bad credential.
- **At link time** Executor runs the check before the link is saved. An
  `unauthorized` or `forbidden` answer refuses the link, with the message in
  the form, and no hook runs. Any other answer links the account, and the
  app's page shows it.
- A check has 10 seconds. Executor replaces the credential's own values in its
  message with `[credential]`.
- A provider with no `check` links its accounts unchecked.

A `user` slot may take a provider whose method is `client_credentials`, as an
`app` slot may: each member links with their own client.

## Gmail push (Pub/Sub)

Gmail tells an app about new mail through Google Cloud Pub/Sub, not a webhook
of its own:

1. **A topic, as a setting:** `projects/<project>/topics/<topic>`, in the Google
   project that owns the OAuth client. Its push subscription delivers to a
   public path of the app (say `/webhooks/gmail`), with an authentication token
   whose audience is that path's full address.
2. **A watch per mailbox:** `POST https://gmail.googleapis.com/gmail/v1/users/me/watch`
   with `{ "topicName": "<topic>", "labelIds": ["INBOX"] }`. It answers an
   `expiration` about a week out, so a scheduled job renews each watch before
   it ends.
3. **The route checks the sender before anything else** (identity.md):
   - the `Authorization: Bearer <token>` is an RS256 JWT signed by a key from
     the issuer's keys, `https://www.googleapis.com/oauth2/v3/certs` for Google;
   - its `iss` is the issuer the app's provider signs in at:
     `https://accounts.google.com` or `accounts.google.com` for Google. A
     provider aimed at a test service gets tokens from that service's issuer,
     so take the issuer from the same place as the provider's, never a fixed
     string;
   - its `aud` is the route's own address, and `exp` is in the future;
   - its `email` is the service account set on your own push subscription,
     with `email_verified` true, and the body's `subscription` is that
     subscription. Anyone with a Google project can push to your address
     with a token Google signed, so the audience alone proves nothing. Keep
     both as settings, and refuse every push while they are unset;
   - anything else gets `403`, and a token that won't parse is a `403` too,
     not a crash.
4. **Then the body:** `message.data` is base64 JSON `{ emailAddress, historyId }`.
   Read the mailbox's history since the last `historyId` you stored. The push
   names no messages.

Where Pub/Sub can't reach the app (a local Executor), there is no push:
check every minute instead, and say so (identity.md).

## An OAuth service with no discovery

Most services publish no OAuth metadata and allow no dynamic registration.
Declare their endpoints with `Provider.oauth2`. A service that does publish
metadata is declared with `discover: "<issuer>"` instead, and Executor
registers its own client where the service allows it.

<!-- sample: samples/oauth.ts#oauth-endpoints -->

```ts
// A service with no discovery and no dynamic registration: declare its endpoints. The client id
// and secret are not in the app: a person registers them with Executor (see the text).
export const Example = Provider.oauth2({
  name: "Example",
  authorizationUrl: "https://example.com/oauth2/authorize",
  tokenUrl: "https://api.example.com/oauth2/token",
  scopes: ["messages.read", "offline.access"],
  hosts: ["api.example.com"],
});
```

<!-- /sample -->

The client id and secret are not in the app's code. A person creates an OAuth
app in the service's developer settings, with the redirect URI
`<Executor's address>/api/oauth/callback`, and gives Executor its id and
secret:

- **On a local Executor**, either type them into the connect page when it finds
  no client for the service (it saves them as the client), or register them:
  `POST /v1/oauth-clients` with `{ owner, issuer, clientId, clientSecret }`. For
  a provider with no discovery, `issuer` is the origin of its token URL
  (`https://api.example.com` for the sample above);
  `GET /v1/oauth-client-issuers?provider=<id>` returns it.
- **On self-host and Cloud**, an administrator registers it:
  `POST /api/organizations/<organization>/oauth-clients` with the `issuer`,
  the client's id and secret, and optionally the audience that may sign in
  with it.

Every app of that owner that signs in at that server can then use the client,
but a connection made through the API names it: `client: { id }` in the
`…/oauth/start` body. Without it, a provider with no discovery answers
`OAuthClientUnavailable`. The connect page asks when there is more than one. In tests none of this is needed: `tokens` stands in for the linked
account.

One exception, for now: a service that signs its webhooks with the OAuth
client's secret (X does) needs the app to check that signature, and the app is
not given the client's secret. Declare it again as a `Settings.secret`, and the
person pastes the same secret there.

## Settings and secrets

A setting is read with Effect's own `Config`, as an environment variable would
be on a computer:

<!-- sample: samples/settings.ts#setting -->

```ts
// A setting: Effect's own Config, as an environment variable would be read on a computer. A
// setting is text, and Config parses it: a number, a length of time, a choice. Its declared
// default is what Config reads until a person sets it.
export const zone = Config.String("TIME_ZONE");
export const batchSize = Config.Int("BATCH_SIZE");
export const pollEvery = Config.Duration("POLL_EVERY");
```

<!-- /sample -->

A secret is declared with `Settings.secret` and read as `settings.NAME`. It
comes back `Redacted`: it prints as `<redacted>` in logs and errors, and
`Redacted.value` takes the value where it is used.

<!-- sample: samples/settings.ts#secret -->

```ts
// A secret comes back Redacted: it prints as <redacted> in logs and errors. Take the value
// only where it is used.
export const sign = (body: string) =>
  Effect.gen(function* () {
    const secret = yield* settings.SIGNING_SECRET;
    const key = yield* Effect.promise(() =>
      crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(Redacted.value(secret)),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      ),
    );
    return new Uint8Array(
      yield* Effect.promise(() => crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body))),
    );
  });
```

<!-- /sample -->

`Settings.generated()` is a random secret Executor makes once, for the app's own
use (signing what it sends and later checks). It is never shown to anyone and
cannot be set, so it cannot be a key the app hands to a client or a service:
for that, declare a `Settings.secret` that a person sets.

## The caller's account

Two things about the addresses an account is used with:

- Give a provider `https` addresses. A request to an `http` address that the
  service redirects to `https` reaches it without its token: `fetch` drops
  `Authorization` on a redirect to another origin, and `http` to `https` is one.
- Build a URL from a base address by joining paths, not with
  `new URL("/v1/messages", base)`: a path that starts with `/` replaces the
  base's own path, so a base like `https://host/instance/123` loses its
  instance.

`accounts.user.gmail.mine` is the caller's. Its `http` is Effect's
`HttpClient` with the token attached. On a 401 it tells Executor the token was
refused and tries once more with a renewed one. If that's refused too, it
reports it again and hands your code the second `401` response. For an API
key, or a grant Executor can't renew, that `401` is the end: the member has to
link the account again, and the same call answers `401` until they do.
A token the service revoked is the member's to fix, by linking the account
again: nothing you change in the app or in Executor brings it back. Once it's
been refused, reading that member's account fails with `NeedsReconnection`
until they do. Background work for that member that runs again meets the same
`NeedsReconnection` each time, and its run's failure says why.
`accessToken` gives the token itself (`Redacted`) for anything that isn't
HTTP. `account.reportRejected(token)`
(`(token: Redacted<string>) => Effect<void, AccountUnavailable>`) tells Executor
the service refused that token, the one `accessToken` gave; `accessToken` read
after it gives a renewed token where Executor can renew one. For HTTP, use `http`
instead: it reports a refused token itself.

<!-- sample: samples/accounts.ts#rejected -->

```ts
// A token used outside HTTP (a CLI, a socket). When the service refuses it, report that same
// token, then read a fresh one. Prefer `http` where you can: it does this itself.
const sendOverSocket = (token: Redacted.Redacted<string>) =>
  Effect.succeed(Redacted.value(token).length > 0 ? ("sent" as const) : ("refused" as const));

export const sendAsCaller = Effect.gen(function* () {
  const gmail = yield* accounts.user.gmail.mine;
  const token = yield* gmail.accessToken;
  if ((yield* sendOverSocket(token)) === "sent") return "sent";
  yield* gmail.reportRejected(token);
  return yield* sendOverSocket(yield* gmail.accessToken);
});
```

<!-- /sample -->

Declared as the tool's failure, `Accounts.NotLinked` reaches an agent as its
message alone, without the page where the person links the account. To give
the agent the account and that page, declare a tagged struct and map
`NotLinked` onto it (mcp.md, "Failures an agent can act on").

<!-- sample: samples/accounts.ts#mine -->

```ts
// The caller's own account. Declare NotLinked as a failure: the agent gets its message and the
// page where the person links the account.
export const Inbox = Tool.make("inbox_size", {
  description: "How many messages are in the caller's Gmail",
  success: Schema.Struct({ email: Schema.String, messages: Schema.Finite }),
  failure: Accounts.NotLinked,
  dependencies: [HttpClient.HttpClient],
});

export const InboxTools = Toolkit.make(Inbox);

export const InboxLive = InboxTools.toLayer({
  inbox_size: () =>
    Effect.gen(function* () {
      const gmail = yield* accounts.user.gmail.mine;
      const profile = yield* gmail.http
        .get("https://gmail.googleapis.com/gmail/v1/users/me/profile")
        .pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(Profile)));
      return { email: profile.emailAddress, messages: profile.messagesTotal };
    }).pipe(
      // Anything but NotLinked is not the agent's to fix: it reaches it as an internal error.
      Effect.catchIf(
        (error) => error._tag !== "NotLinked",
        (error) => Effect.die(error),
      ),
    ),
});
```

<!-- /sample -->

`NeedsReconnection` means the grant stopped working (revoked, or the provider
refused a renewal); its `url` is where the person reconnects it.
`AccountUnavailable` means Executor could not answer.

## Every member's, in background work

A scheduled job or a workflow has no caller. `accounts.user.gmail.all` is a
`Stream` of every member who linked the account; `accounts.user.gmail.of(id)`
is one member's (put the user id in a workflow's payload). An `app` account is
`yield* accounts.app.slack`.

<!-- sample: samples/accounts.ts#every-member -->

```ts
// Background work has no caller: go over every member who linked the account. One member's
// failure must not stop the others, so each is handled on its own.
export const DailyCount = ClusterCron.make({
  name: "daily-count",
  cron: Cron.parseUnsafe("0 0 8 * * *", "UTC"),
  execute: Effect.gen(function* () {
    const channel = yield* Config.String("DIGEST_CHANNEL");
    yield* accounts.user.gmail.all.pipe(
      Stream.runForEach((gmail) =>
        gmail.http.get("https://gmail.googleapis.com/gmail/v1/users/me/profile").pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(Profile)),
          Effect.flatMap((profile) =>
            Effect.log(`${channel}: ${gmail.userId} has ${profile.messagesTotal} messages`),
          ),
          Effect.catch((error) => Effect.logWarning(`skipped ${gmail.userId}`, error)),
        ),
      ),
    );
  }).pipe(Effect.orDie),
});
```

<!-- /sample -->

## Several accounts in one slot

`Provider.many(provider)` declares a slot where a member links as many accounts
of one provider as they like: a work and a personal Gmail, say. Linking another
one adds it and never replaces one already linked. A slot declared without it
holds one account, as above.

<!-- sample: samples/many.ts#declare -->

```ts
export const accounts = Accounts.declare({
  user: { mail: Provider.many(Gmail), calendar: Gmail },
});
```

<!-- /sample -->

- **`accounts.user.mail.mine`** is the caller's accounts, as an array, oldest
  linked first. It is empty before any is linked.
- **`of(userId)`** is that member's accounts.
- **`all`** is a `Stream` of every account every member linked.
- **`pick(id)`** is one of the caller's own accounts. It fails with `NotLinked`
  (with the link page's `url`) when the id is not one of theirs.
- **A `many` app slot** (`app: { inboxes: Provider.many(Gmail) }`) is an effect
  of the array.

Each listed account has:

- **`id`:** Executor's id for it. It stays the same for as long as the account
  stays linked, across renewals, checks and deploys.
- **`label`:** the name the member gave it ("Work Gmail").

A tool that works on one of them takes the id in its input, and another tool
lists the choices:

<!-- sample: samples/many.ts#pick -->

```ts
// One tool lists the caller's accounts with their ids; the others take an id.
export const Mailboxes = Tool.make("mailboxes", {
  description: "The caller's linked Gmail accounts, each with the id the other tools take",
  success: Schema.Array(Mailbox),
  failure: Failure,
  dependencies: [HttpClient.HttpClient],
}).annotate(Tool.Readonly, true);

export const Labels = Tool.make("labels", {
  description: "The labels of one of the caller's Gmail accounts, by its id",
  parameters: Schema.Struct({ accountId: Schema.String }),
  success: Schema.Array(Schema.String),
  failure: Failure,
  dependencies: [HttpClient.HttpClient],
}).annotate(Tool.Readonly, true);

export const MailTools = Toolkit.make(Mailboxes, Labels);

export const MailLive = MailTools.toLayer({
  mailboxes: () =>
    Effect.map(accounts.user.mail.mine, (all) =>
      all.map((account) => ({ id: account.id, label: account.label })),
    ),
  labels: ({ accountId }) =>
    Effect.gen(function* () {
      const account = yield* accounts.user.mail.pick(accountId);
      const { labels } = yield* account.http
        .get("https://gmail.googleapis.com/gmail/v1/users/me/labels")
        .pipe(
          Effect.flatMap(
            HttpClientResponse.schemaBodyJson(Schema.Struct({ labels: Schema.Array(Label) })),
          ),
          Effect.orDie,
        );
      return labels.map((label) => label.name);
    }),
});
```

<!-- /sample -->

**Hooks and the provider's check** run for the one account being linked or
unlinked, as for any slot. `event.account.id` says which, so a hook stores what
it registers (a webhook per mailbox) by that id, not by the member.

**A webhook that matches a push to an account** can match on the account's
`externalId` (the check's answer). That id is per account, so a member's two
Gmail addresses each get their own push.

**Unlinking** from a `many` slot names the account:
`DELETE …/accounts/mail/link?account=<id>`, or the account's own Unlink button on
the app's page. Without `?account=`, the answer is 400 `AccountNotNamed`.

**Changing a `many` slot to a single one** in a later deploy:

- keeps, for each member (or for the app, in an app slot), the account linked
  most recently;
- unlinks the rest, and their unlink hooks run;
- answers the deploy with an `AccountsNarrowed` warning saying how many were
  unlinked.

**`RemoteMcp.proxy`** takes one account's `http`, so a `many` slot backs it
through one picked account:
`Effect.map(accounts.user.mail.pick(id), (account) => account.http)`.

**`id` on single slots:** every `Account` has an `id`. It is always set on a
listed account, on `.all` and on a hook's account. A single slot's `.mine` and
`.of` ask Executor nothing until a token is needed, so their `id` is
`undefined`.

**In `apps/testing`**, each account of a `many` slot is keyed `#<id>`:
`tokens: { "mail:u1#work": "t1", "mail:u1#home": "t2" }`. Then
`test.link("mail:u1#work")` runs that account's hooks.

## Hooks on linking and unlinking

`Accounts.hooks(accounts, { onLink, onUnlink })` runs code when an account is
linked, and before it is unlinked: typically to register something at the
provider (a webhook) and remove it again. The app's description says how many link
and unlink hooks it registered, so an agent that deploys it can see that
linking an account will run code. For a webhook per account, `Webhooks.make`
registers and unregisters the subscription itself and checks each delivery:
see [webhooks.md](webhooks.md).

<!-- sample: samples/hooks.ts#hooks -->

```ts
import { Accounts } from "apps";
import { GitHub } from "apps/providers/github";
import { Effect, Schema } from "effect";
import { HttpClientRequest, HttpClientResponse } from "effect/http";

export const accounts = Accounts.declare({ user: { github: GitHub }, app: {} });

const callback = "https://notes.example.com/webhooks/github";
const repositoryHooks = "https://api.github.com/repos/acme/notes/hooks";

const RepositoryHooks = Schema.Array(
  Schema.Struct({
    id: Schema.Number,
    config: Schema.Struct({ url: Schema.optionalKey(Schema.String) }),
  }),
);

const ours = (account: Accounts.Account) =>
  account.http.get(repositoryHooks).pipe(
    Effect.flatMap(HttpClientResponse.schemaBodyJson(RepositoryHooks)),
    Effect.map((hooks) => hooks.filter((hook) => hook.config.url === callback)),
  );

export const hooks = Accounts.hooks(accounts, {
  onLink: (event) =>
    Effect.gen(function* () {
      if ((yield* ours(event.account)).length > 0) return;
      yield* event.account.http.execute(
        HttpClientRequest.post(repositoryHooks).pipe(
          HttpClientRequest.bodyJsonUnsafe({
            config: { url: callback, content_type: "json" },
            events: ["push"],
          }),
        ),
      );
    }),
  onUnlink: (event) =>
    Effect.gen(function* () {
      for (const hook of yield* ours(event.account)) {
        yield* event.account.http.execute(
          HttpClientRequest.delete(`${repositoryHooks}/${hook.id}`),
        );
      }
    }),
});
```

<!-- /sample -->

- **The link hook runs for `app` accounts too.** There `event.account.userId`
  is undefined. `event.account` has `name`, `owner` (`{ kind: "user", userId }`
  or `{ kind: "app" }`), `userId`, `label`, `externalId` (the account's id at
  the provider, when its check says), and `http`, `accessToken`, `credential`
  and `reportRejected`, as any account does.
- **The link hook runs more than once for one account.** After a person links
  it (`event.cause === "link"`), again after every deploy for every account
  already linked (`"deploy"`), and again when a failed delivery is retried
  (same `event.id`). Make it safe to repeat: look for what you registered
  before, as the sample does. A hook that re-baselines (say, marks a
  mailbox's current mail as seen, so only new mail is reported) would, run
  again at every deploy, silently mark unread mail as seen each time; keep the
  baseline it set before.
- **A link hook runs after the link is saved**, so the account is usable
  before the hook finishes. Data that arrives for the account in between (a
  message the app polls) is there before whatever the hook registers; take it
  into account rather than treating it as new.
- **A link hook that fails does not undo the link**: the account stays linked
  and its tokens work. The failure is listed with the app's accounts until a
  retry succeeds, and the member can link again to deliver it afresh.
- **A failing link hook is retried** 10 seconds, 1 minute, 5 minutes and 30
  minutes after the failures before, then given up on until the next deploy.
  A hook fails by failing its Effect, throwing, or taking longer than 30
  seconds.
- **The unlink hook runs while the credential still works,** for at most 30
  seconds from when the hook starts (`"unlink"`, also when another account
  replaces it; `"removed"` when the account, or the app itself, is removed
  from Executor). If it fails or runs out of time the unlink
  happens anyway, and it is not retried. If the app cannot be reached when the
  unlink starts, the hook runs late, when it can; it is given up on only after
  36 minutes without reaching the app, and that is listed with the app's
  accounts. Until the hook runs, Executor hands out no token for the account;
  a token the app already holds is not revoked at the provider. When a member
  is removed from the organization, the hook runs for each account they linked
  (`cause: "unlink"`) and gets their credential, so it can remove what the app
  registered at the provider. Nothing else does: from the moment they leave, a
  tool call, a job, `.all`, `.of`, `.mine` elsewhere and any other app get
  `NotLinked`. A hook that runs more than 10 minutes after the departure,
  because the app could not be reached, gets `NotLinked` too, and the app's
  accounts record that the cleanup may not have happened. Remove the app's own
  data by `event.account.userId` or `externalId` either way, and catch
  `NotLinked` on the provider call. Executor revokes nothing at the provider
  itself.
- Each attempt is recorded as a call of kind `hook` (`linked:<account>`,
  `unlinking:<account>`), and given-up deliveries are listed with the app's
  accounts. Read them with `appRecords.calls` (`kind: "hook"`), or
  `GET …/apps/:app/records/calls?kind=hook`. A hook that has not started yet
  has no row, so no row means it has not run, not that it ran and did nothing.
- **While a hook keeps failing,** record why where a person looks (the app's
  page, or a tool's answer: "waiting for the webhook, because X refused the
  address"), and fail the hook so Executor retries it. A hook that succeeds
  with nothing registered is never tried again.
- `event.account.http` attaches the token only on the provider's declared
  `hosts`, and fails without sending anything elsewhere. For another address,
  read `event.account.accessToken` and use a client of your own.

## Testing

`tokens` in `apps/testing` stands in for linked accounts: `"<account>"` for an
`app` account, `"<account>:<userId>"` for a member's. Anyone not listed has not
linked it. To answer as the service would, give the test an `http` client
(testing.md).

<!-- sample: samples/accounts.test.ts#test -->

```ts
import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { app } from "./accounts.ts";

it.effect("a member who has not linked Gmail is told where to link it", () =>
  Effect.gen(function* () {
    const inbox = yield* Testing.make(app, {
      // u1 has linked Gmail (this token is what the app gets); u2 has not.
      tokens: { "gmail:u1": "test-token-u1", slack: "xoxb-test" },
      settings: { SIGNING_SECRET: "test-secret" },
    });
    const call = yield* inbox.callTool("inbox_size", {}, { as: "u2" });
    expect(call.isError).toBe(true);
    expect(call.text).toContain("gmail");
  }).pipe(Effect.scoped),
);
```

<!-- /sample -->
