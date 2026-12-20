# Who is calling, and who may

## The caller

`Session.current` is the signed-in member who made the request: `user.id`,
`user.name`, `user.email`, `organization.id`, and `role` (`owner`, `admin` or
`member`) where Executor knows one. It works in a route and in a tool call. In
background work (a scheduled job, a workflow) there is no caller, and it fails
with `NoSession`: pass the user id into the workflow's payload instead.

Executor doesn't tell the app a member's time zone (or locale), and settings
are the whole app's, not a member's. An app that needs a member's zone asks
them: a tool or the page where each member sets their own, stored in the app's
database under `user.id`.

<!-- sample: samples/session.ts#session -->

```ts
import { Session } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

// The caller of the current request. In a scheduled job or a workflow there is none.
export const Me = HttpRouter.add(
  "GET",
  "/me",
  Session.current.pipe(
    Effect.map((session) =>
      HttpServerResponse.jsonUnsafe({
        id: session.user.id,
        organization: session.organization.id,
        role: session.role ?? null,
      }),
    ),
    Effect.catchTag("NoSession", (error) =>
      Effect.succeed(HttpServerResponse.jsonUnsafe({ error: error.message }, { status: 401 })),
    ),
  ),
);
```

<!-- /sample -->

## Public paths

By default only signed-in members of the organization reach the app; Executor
refuses anyone else before the app wakes. A path declared public is reachable
by anyone, with no caller: an inbound webhook, say. Patterns are exact paths,
or a prefix ending in `/*`. On a public path the app receives the caller's
`Authorization` header as sent, unless it is an Executor credential (an
Executor API key or session), which Executor removes first: the app then sees
no key, and answers as it would to a caller who sent none.

Every deploy's answer lists the paths it made public in `publicPaths` (empty
when there are none). Read it after each deploy: a path made public only to
test it is reachable by anyone until a deploy takes it out.

Anyone can reach a public path, so Executor limits how often each address may,
per app: 10 writes a minute (any method but `GET` and `HEAD`) and 60 requests
a minute of any kind, static page files included. Past either limit the
request is answered `429` with `{ "_tag": "RateLimited", "retryAfterSeconds" }`
and a `Retry-After` header, before the app is called. The write limit is exact
everywhere. The request limit is exact on local and self-hosted Executor, and
approximate on Cloud: there, a burst can pass more than 60 before it is
refused. Members on private paths are not limited this way.

<!-- sample: samples/access.ts#access -->

```ts
import { Access } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

// Anyone may post here; every other path needs a signed-in member of the organization.
export const access = Access.declare({ public: ["/webhooks/stripe"] });

export const StripeWebhook = HttpRouter.add(
  "POST",
  "/webhooks/stripe",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const body = yield* request.text;
    yield* Effect.log(`received ${body.length} bytes`);
    return HttpServerResponse.text("ok");
  }).pipe(Effect.orDie),
);
```

<!-- /sample -->

A public path is reachable by anyone, so the sample's "ok" is only where the
work starts. Before acting on a webhook, check who sent it: the sender's
signature over the raw body (Stripe's `Stripe-Signature`, GitHub's
`X-Hub-Signature-256` HMAC; see [accounts.md](accounts.md) for an HMAC check),
or, for Google's Pub/Sub push, a token Google signed whose audience is the
app's address, whose `email` is the service account set on your own push
subscription with `email_verified` true, and a body whose `subscription` is
that subscription. An audience alone is not enough: anyone with a Google
project can create a push subscription to your address, and Google signs its
token too. Keep the subscription and its service account as settings, and
refuse every push while they are unset. Answer 403 when the check fails, and
act only after it passes.

A page for people without an account (a booking form) is the same: declare
its path public. With `/` public, Executor serves the built page to anyone,
with its files under `assets/`, where Vite puts the scripts, styles and images
it bundles. Any other file the build writes, such as one copied from
`ui/public/` (`/logo.png`, `/favicon.ico`), is public only when its path is
declared too: add `"/logo.png"`, or `"/images/*"` for a folder. That way a
file left in the build is never shared just because a page is. Each deploy
names, in a `PageFilesNotPublic` warning, any file a public page refers to in
its HTML (`src`, `href`, `srcset`) or in a stylesheet it loads (`url(…)`) that
an anonymous visitor would be refused, with the line to add. A file the
page's script fetches by its own path is not found that way: declare it
yourself. An HTTP route on a public path can also return its own HTML.

A browser form on such a page posts to the app with the app's own origin:
Executor answers at an app's address with `referrer-policy: same-origin`, so a
plain `<form method="post">` reaches the app.

To check from outside that a path is public, have the person open it signed
out (or as someone who isn't a member).

## The app's own address, and webhooks

`App.url` is the app's address (and `App.id` its id). A service that delivers
webhooks needs an address it can reach, which for most services means public
https on the standard port. On a local or self-hosted Executor the app's
address is not public: an app that needs webhooks there falls back to polling,
and says so (in a tool's answer or on its page), rather than registering a
webhook the service will refuse. A test service (an emulator) may accept an address the
real service refuses, so a test that registers a local webhook proves nothing
about production.

`Webhooks.make` keeps one webhook subscription for each linked account and
checks every delivery's signature before the app sees it: see
[webhooks.md](webhooks.md).

On Executor Cloud the address is public https, but it can take a few seconds
to answer after an organisation's first deploy (its certificate is being
issued), and the app cannot ask whether it is ready. A service that checks the
address when a webhook is registered (X's challenge, for one) refuses it in
that window. When registering fails, fail the hook: Executor retries it (see
[accounts.md](accounts.md)), and a later try finds the address answering.

<!-- sample: samples/address.ts#address -->

```ts
// Where a service should send this app's webhooks, and whether it can at all: most services
// deliver only to a public https address on the standard port. A local or self-hosted Executor
// gives an app an address like http://app-<id>.localhost:4789, which nothing outside reaches.
export const webhookTarget = Effect.map(App.url, (base) => {
  const address = new URL(base);
  const reachable =
    address.protocol === "https:" &&
    address.port === "" &&
    !address.hostname.endsWith(".localhost");
  return { url: `${base}/webhooks/service`, reachable };
});
```

<!-- /sample -->
