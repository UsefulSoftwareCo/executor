# Account hooks

`Accounts.hooks(accounts, { onLink, onUnlink })` runs code when an account is linked to the app
and before it is unlinked: typically to register something at the provider (a webhook, a
subscription) and remove it again. [`account-hooks.ts`](./account-hooks.ts) is a compiled
example of both, registering a GitHub repository webhook.

## The link hook may run more than once for one account

`onLink` runs after a person links an account (`event.cause === "link"`). It runs again:

- after **every deploy** of the app, for every account already linked (`cause: "deploy"`), so a
  hook added in a later version also runs for accounts linked before it existed;
- when a delivery that failed is **retried** (same `event.id`).

So make it safe to repeat. Look for what you registered before registering it, as the example
does with the webhook's address. Do not count on running once per link.

## The unlink hook runs with a working credential, a departure's included

`onUnlink` runs before the account is unlinked. While it runs, `event.account` hands out working
tokens, so it can call the provider to remove what the app registered there, when:

- a person unlinks the account, or links another in its place (`cause: "unlink"`);
- a member is removed from the organization (also `"unlink"`), for each account they linked for
  themselves;
- the account is removed from Executor, or the app itself is removed (both `"removed"`).

**When a member leaves the organization, only their unlink hook acts as them.** From the moment
they leave, every other request for their credential fails with `NotLinked`: a tool call, a job,
`.all`, `.of` and `.mine` in any other invocation, and any other app. Their unlink hook gets the
credential only while it is delivering that account's unlink, and only within **10 minutes** of
the departure. A hook that runs later, because the app could not be reached, still runs, but
without the credential; the app's accounts then record that anything it registered at the
provider with that account may still be there. Either way the hook receives:

- `event.id`, stable for this delivery;
- `event.account.name`, the account the app declared;
- `event.account.owner` and `event.account.userId`, the member who left;
- `event.account.label`, the account's name in Executor, when known;
- `event.account.externalId`, their id at the provider, when the provider's profile says.

**An account a member linked for the whole app is used only while they belong to the
organization.** While they do not, requests for it fail with `NotLinked` and lists leave it out,
but it stays linked: it works again if they rejoin, and no unlink hook runs until someone unlinks
or replaces it. That hook runs without the credential.

So remove the app's own data by `userId` or `externalId` whatever happens, and catch `NotLinked`
on the provider call.

**Executor revokes nothing at the provider itself.** A webhook or subscription the app
registered stays there unless the hook removes it, it expires at the provider, or someone
removes it.

The unlink hook has **30 seconds**, counted from when it starts. If it fails, or has not
finished by then, the unlink happens anyway and the failure is recorded. It is not retried: the
link is gone afterwards. Unlinking stops Executor handing out tokens for the account, except to
the hook while it runs (for a member who left, within 10 minutes of their departure); a token
the app already holds is not revoked at the provider.

If the app cannot be reached when the unlink starts, the hook does not start then, and it is not
dropped for that: Executor rings the app again until it is reached, and the hook runs late. Only
after **36 minutes** without reaching the app does Executor give it up, unlink the account
without it, and list that with the app's accounts.

## A hook that fails is retried, then given up on

A link hook that fails (fails its Effect, throws, or takes longer than 30 seconds) is retried
10 seconds, 1 minute, 5 minutes and 30 minutes after the failures before. If the fifth attempt
fails too, Executor gives up on that delivery.

What the author sees:

- each attempt is one call of kind `hook` in the app's records (name `linked:<account>` or
  `unlinking:<account>`, outcome `ok`, `error` or `crashed`, with the error message);
- a delivery that was given up on, and every failed unlink hook, is listed with its last error in
  the app's accounts (`hookFailures` from the app's accounts endpoint);
- the next deploy offers the account to the link hook again (`cause: "deploy"`), with a fresh
  set of attempts.

A deploy or a settings change waits for a hook that is already running, up to its 30 seconds,
before it restarts the app, so a restart does not cut a hook short.

## `account.http` stays on the provider's hosts

Inside a hook, as everywhere, `event.account.http` attaches the token only to requests for one of
the hosts the provider declares (`hosts`), and fails otherwise without sending anything. To call
another address with the token, read it with `event.account.accessToken` and use a client of your
own. The external id a link hook sees comes from the provider's `profile`, which the app reads with
the account's token just before the hook runs.
