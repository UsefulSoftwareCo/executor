# Webhooks

`Webhooks.make` keeps one webhook subscription for each linked account. It registers the
subscription when the account is linked and unregisters it when the account is unlinked. Each
delivery is checked against the provider's signature over its raw bytes, then handed to the app
with the exact account its subscription was made for, and only while that account is still linked.
The result is a Layer, merged into `app` like any other part.

## One address per account

The default suits a provider with a registration API, such as GitHub. Each account gets its own
address, `<path>/<subscription>`, and its own secret, which `register` hands to the provider.
`<path>/*` is declared public.

<!-- sample: samples/webhooks.ts#per-account -->

```ts
import { Accounts, Webhooks } from "apps";
import { GitHub } from "apps/providers/github";
import { Effect, Layer, Redacted, Schema } from "effect";
import { HttpClientRequest, HttpClientResponse } from "effect/http";

export const accounts = Accounts.declare({ user: { github: GitHub } });

const Hook = Schema.Struct({ id: Schema.Number });

// Each member who links GitHub gets one hook on their own repository, with its own address and
// secret. Linking again, after a deploy or a retry, registers nothing new.
export const PullRequests = Webhooks.make({
  account: accounts.user.github,
  path: "/webhooks/github",
  state: Schema.Struct({ hookId: Schema.Number, repository: Schema.String }),
  signature: Webhooks.hmacSha256({ header: "x-hub-signature-256", prefix: "sha256=" }),
  // GitHub sends a delivery again with the same id: with it, handle runs once per delivery.
  id: ({ headers }) => headers["x-github-delivery"] ?? "",
  register: ({ account, callbackUrl, secret }) =>
    Effect.gen(function* () {
      const repository = "acme/web";
      const hook = yield* account.http
        .execute(
          HttpClientRequest.post(`https://api.github.com/repos/${repository}/hooks`).pipe(
            HttpClientRequest.bodyJsonUnsafe({
              name: "web",
              events: ["pull_request"],
              config: { url: callbackUrl, content_type: "json", secret: Redacted.value(secret) },
            }),
          ),
        )
        .pipe(
          Effect.flatMap(HttpClientResponse.filterStatusOk),
          Effect.flatMap(HttpClientResponse.schemaBodyJson(Hook)),
        );
      return { hookId: hook.id, repository };
    }),
  unregister: ({ account, state }) =>
    account.http
      .del(`https://api.github.com/repos/${state.repository}/hooks/${state.hookId}`)
      .pipe(Effect.asVoid),
  // Runs only after the signature over the raw bytes checked. Start a workflow and return.
  handle: ({ account, delivery }) =>
    Effect.log(`${delivery.body.byteLength} bytes for ${account.userId}`),
});

export const app = Layer.mergeAll(PullRequests);
```

<!-- /sample -->

- **`account`:** `accounts.user.x` gives one subscription per member; `accounts.app.x` gives one
  for the app. A `Provider.many` slot gives one per linked account, so a member with two accounts
  has two subscriptions.
- **`state`:** a Schema for what `register` returns and `unregister` needs, such as the
  provider's hook id.
- **`register`:** runs on the account's link hook. A link hook runs again after every deploy and
  when a delivery is retried. A subscription the account already has is kept, and `register` is
  not called again.
- **`unregister`:** runs on the unlink hook. The subscription is forgotten even when `unregister`
  fails, for example for a member who left, whose token then answers `NotLinked`. That failure
  shows on the app's page.
- **`handle`:** runs only after the signature checks, and only while the account the subscription
  was made for is still linked. It gets that account (with its `id`), its state and the delivery's
  headers and raw bytes. A link that ended, by an unlink or by linking another account in its
  place, takes no more deliveries, even before its unlink hook has run. Start a workflow from it
  and return, so the provider gets its answer quickly.
- **`id`:** the provider's id for a delivery, such as GitHub's `x-github-delivery`. With it,
  the id is claimed in the app's own database before `handle` runs. A delivery sent again after
  `handle` succeeded is answered 204 without `handle`; one sent while `handle` is still running is
  answered 409, for the provider to retry. `handle` has ten minutes: past them it is stopped and
  answered 500, and the provider's retry may run it again. When `handle` fails the id is released,
  so the retry runs `handle` again. The last 1000 ids for each member are kept, for at most seven
  days.
  - **Two members, one event:** GitHub sends an event to every hook that covers the repository,
    all with the same id. Each member's `handle` runs once for it, with their own account. A member
    whose two accounts both cover the repository gets it once, through the account whose delivery
    came first.
  - **With `route`,** the id covers the delivery for every account it reaches, and the last 1000
    ids are the address's.
  - **What "once" does not cover:** if the app stops after the claim and before it answers, a
    retry after those ten minutes runs `handle` again. Writes to the app's own database can share
    a transaction with the work; anything outside it (a message sent, a call to another service)
    needs its own idempotency, such as a workflow with an idempotency key.
  - **Without `id`,** a delivery the provider sends again, or anyone who captured it sends again,
    reaches `handle` again: make `handle` safe to repeat.

## One address for the app: `route`

X and Slack send every account's events to the app's one webhook, and sign with the app's own
secret. With `route`, the app has one address, `<path>`. `route` returns the provider's ids of
the accounts a delivery is for: X's `filter.user_id`, Slack's `team_id`, or the email address in
a Gmail push. Each linked account whose `externalId` is one of them gets the delivery.
`register` is still called for each account. It gets the shared address and no secret, since
the app holds its own. An account named by a delivery whose link has ended is skipped; the others
still get it.

<!-- sample: samples/webhooks-routed.ts#routed -->

```ts
import { Accounts, Provider, Settings, Webhooks } from "apps";
import { Cron, Effect, Layer, Schema } from "effect";

const X = Provider.oauth2({
  name: "X",
  authorizationUrl: "https://x.com/i/oauth2/authorize",
  tokenUrl: "https://api.x.com/2/oauth2/token",
  scopes: ["dm.read", "users.read", "offline.access"],
  hosts: ["api.x.com"],
});

export const accounts = Accounts.declare({ user: { x: X } });

const settings = Settings.declare({
  X_CLIENT_SECRET: Settings.secret("X OAuth 2.0 client secret", {
    description: "X signs its CRC answers and deliveries with this.",
  }),
});

const Delivery = Schema.fromJsonString(
  Schema.Struct({ data: Schema.Struct({ filter: Schema.Struct({ user_id: Schema.String }) }) }),
);

// X sends every member's events to the app's one webhook and signs with the app's own secret,
// so the app has one address, and route names which linked account a delivery is for.
export const DirectMessages = Webhooks.make({
  account: accounts.user.x,
  path: "/webhooks/x",
  state: Schema.Struct({ subscriptionId: Schema.String }),
  signature: Webhooks.hmacSha256({
    header: "x-twitter-webhooks-signature",
    prefix: "sha256=",
    encoding: "base64",
  }),
  secret: settings.X_CLIENT_SECRET,
  handshake: Webhooks.xCrc,
  route: ({ body }) =>
    Effect.map(Schema.decodeUnknownEffect(Delivery)(new TextDecoder().decode(body)), (delivery) => [
      delivery.data.filter.user_id,
    ]),
  register: () => Effect.succeed({ subscriptionId: "the member's subscription at X" }),
  unregister: () => Effect.void,
  renew: {
    cron: Cron.parseUnsafe("0 0 * * * *", "UTC"),
    run: ({ state }) => Effect.succeed(state),
  },
  handle: ({ account }) => Effect.log(`a direct message for ${account.userId}`),
});

export const app = Layer.mergeAll(DirectMessages);
```

<!-- /sample -->

- **`secret`:** the app's own secret, when the provider signs with it, such as a
  `Settings.secret`. With `route` it is optional, for a provider that signs without a shared
  secret: a Pub/Sub push carries a Google-signed token, which a `Signature` of the app's own
  checks.
- **`handshake`:** a provider's check of the address, answered before `handle`.
  - `Webhooks.xCrc` answers X's `GET ?crc_token=` with the HMAC X expects.
  - `Webhooks.slackChallenge` answers Slack's `url_verification`, once its signature has checked.
- **`Webhooks.slackSignature`:** checks Slack's `v0:<timestamp>:<body>` signature, and refuses a
  timestamp more than five minutes from now.
- **`renew`:** for a subscription that lapses, such as Gmail's seven-day watch. On its `cron`,
  each subscription's `run` gets its account and state, and the state it returns is kept. One
  account's failure is logged and does not stop the others.

## What a delivery is answered

| Case                                                                                       | Answer                         |
| ------------------------------------------------------------------------------------------ | ------------------------------ |
| No subscription at that address                                                            | 404                            |
| No `content-length`                                                                        | 411                            |
| `content-length`, or the body read, over `maxBodyBytes` (default 1 MiB)                    | 413, before the body is read   |
| A signature that does not verify (`crypto.subtle.verify`, which compares in constant time) | 401, before anything is parsed |
| A handshake the provider asked for                                                         | the handshake's answer         |
| The subscription's account is no longer linked (one address per account)                   | 410                            |
| With `id`: an id `handle` already succeeded for                                            | 204, without `handle`          |
| With `id`: an id `handle` is still running for                                             | 409, for the provider to retry |
| With `id`: `handle` still running after ten minutes                                        | 500; the retry may run it      |
| `handle` or `route` fails                                                                  | 500, with the cause logged     |
| Otherwise                                                                                  | 204                            |

A provider that streams its body without `content-length` is refused with 411. GitHub, X, Slack
and Pub/Sub send it.

## Testing a delivery

In `apps/testing`, `link` runs `register` through the stand-in `http`, which keeps the address
and secret it was sent. `fetch(path, { init })` then posts a delivery to the app as the provider
does: to the subscription's path, with `content-length` and a signature made with that secret.

<!-- sample: samples/webhooks.test.ts#webhooks-test -->

```ts
import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { createHmac } from "node:crypto";
import { app } from "./webhooks.ts";

it.effect("a signed delivery reaches handle, and a wrongly signed one is refused", () =>
  Effect.gen(function* () {
    // Answer as GitHub does: who the account is, and the hook register creates, keeping its
    // address and secret.
    const registered: Array<{ url: string; secret: string }> = [];
    const github = HttpClient.make((request) =>
      Effect.sync(() => {
        const answer = (response: Response) => HttpClientResponse.fromWeb(request, response);
        if (request.method === "GET" && request.url.endsWith("/user"))
          return answer(Response.json({ id: 1, login: "grace" }));
        const body = request.body;
        if (request.method !== "POST" || body._tag !== "Uint8Array")
          return answer(new Response(null, { status: 404 }));
        const sent = JSON.parse(new TextDecoder().decode(body.body)) as {
          config: { url: string; secret: string };
        };
        registered.push(sent.config);
        return answer(Response.json({ id: 1 }, { status: 201 }));
      }),
    );
    const pulls = yield* Testing.make(app, {
      http: github,
      tokens: { "github:u1": "test-token" },
      appUrl: "https://pulls.example.com",
    });
    yield* pulls.link("github:u1");
    const hook = registered[0]!;

    // Send a delivery as GitHub does: to the subscription's own path, signed with its secret.
    const deliver = (text: string, secret: string) =>
      pulls.fetch(new URL(hook.url).pathname, {
        init: {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "content-length": String(new TextEncoder().encode(text).byteLength),
            "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(text).digest("hex")}`,
          },
          body: text,
        },
      });
    expect((yield* deliver('{"action":"opened"}', hook.secret)).status).toBe(204);
    expect((yield* deliver('{"action":"opened"}', "a guessed secret")).status).toBe(401);
  }).pipe(Effect.scoped),
);
```

<!-- /sample -->

`endLink(account)` ends a link as Executor does the moment a person unlinks or replaces it,
before the unlink hook runs: deliveries for it are refused from then on, and `unlink` runs its hook
later.

## Where the records live

Each subscription's record, with the Executor id of the account it was made for and its secret
when it has its own, and the index from an account to its subscription, are kept in the app's
`KeyValueStore`. The helper adds no tables to the app's database. A subscription recorded before
records carried the account's id is refused with 410 until the next deploy, whose link hooks fill
the id in.
