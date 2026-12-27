# Managed browser

Runs Executor Browse for Executor, so that apps can use a website through a signed-in browser
profile. It owns the browser process, saved profiles, the hosts each profile may reach, the live
view and Watchers. It does not own accounts, approvals or access to apps.

This is a preview. Apps built with `apps` 2 cannot use it yet.

The Executor app's `app-authoring` skill is the
[guide to building an app from a website](../app-templates/executor/skills/app-authoring/browser.md).
This page covers what the browser does and how to run it.

## Profiles

An app declares one website with `managedBrowserSession` from `apps/browser`. Each account linked
to it has its own browser profile.

```ts
import { array, defineApp, object, query, router, string, type QueryContext } from "apps";
import { managedBrowserSession } from "apps/browser";
import { always } from "apps/operations/approval";

const browser = managedBrowserSession({ url: "https://example.com/" });
const requirements = { app: { accounts: { browser: browser.provider.many() } } };
type Context = QueryContext<typeof requirements>;
const profiles = query(
  { description: "List linked profile IDs.", input: object({}), output: array(string()) },
  async ({ app }: Context) => app.accounts.browser.map((account) => account.id),
);
const title = query(
  {
    description: "Read the page title using a linked profile.",
    input: object({ profileId: string() }),
    output: string(),
    approval: always(),
  },
  async ({ app, signal }: Context, { profileId }) => {
    const account = app.accounts.browser.find((item) => item.id === profileId);
    if (!account) throw new Error("Choose a linked profile.");
    return browser.withPage({ account, signal }, "https://example.com/", (page) =>
      page.evaluate("() => document.title", {}, string()),
    );
  },
);
export default defineApp(requirements, { tools: router({ profiles, title }) });
```

To sign in, find **App accounts** in the app's **Accounts**, choose **Connect new account**, then
**Open browser**. Close the window when you are done to save the profile. Tools can use it at the same
time, each in its own tab with the same sign-in. Everyone who can use the app shares the accounts its
editors link.

Unlinking a profile or deleting an app keeps the saved profile, and a running tool can keep access
until its credential expires. Deleting the account closes its tabs and erases the profile. Deleting
an organization erases all of its profiles. If the browser is unavailable, Executor retries the
cleanup later. To end the session at the site itself, sign out there.

### Hosts a profile can reach

`url` is a public HTTPS page without credentials, a query or a fragment. Changing it needs a new
account link. List the site's other hosts, such as its API and scripts, in `hosts`. Changing those
keeps linked accounts and their sessions.

```ts
const browser = managedBrowserSession({
  url: "https://app.example.com/",
  hosts: ["https://api.example.com", "https://*.example-cdn.com"],
});
```

`*` stands for exactly one label: `https://*.example-cdn.com` covers `a.example-cdn.com`, but not
`a.b.example-cdn.com` or `example-cdn.com`. A wildcard on a shared suffix, such as
`https://*.github.io`, is refused at deploy.

- **Pages** can load from these hosts. Tools can only navigate on the origin of `url`.
- **Direct requests** can reach them too, but carry the profile's cookies only to the site's own
  domain. A login for an identity provider in the same profile stays out of reach, even if the app
  declares that provider's host.
- **A person signing in** can follow any public HTTPS redirect on Local. On Cloud and self-host, or
  if Local's browser runs in its own process, they stay on these hosts.

Whoever runs Executor can approve more hosts for one app, with `resources` entries such as
`{ "app": "app_example", "url": "https://example.org/", "hosts": ["https://cdn.example.org"] }`.
Set them in `BROWSER_TENANT` on [Local](#local) or `BROWSER_TENANTS` on [Cloud](#cloud).

## Pages

`browser.withPage` opens a page and passes it to a handler. Calls on one profile run side by side,
each in its own tab. They share the sign-in, and signing out in one signs out all of them.

| Methods                                                                          | Scope                                                                                                                                                          |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `goto`, `waitForSelector`, `click`, `fill`, `select`, `hover`, `press`, `scroll` | The site's own origin, CSS selectors and a fixed list of keys. Scrolls up to 4000 pixels per axis.                                                             |
| `snapshot()`, `screenshot()`                                                     | Roles, names and selectors without form values, or a JPEG of the visible part.                                                                                 |
| `network.list()`                                                                 | Up to 120 different requests with shortened replies. Needs `observeNetwork: true` beside the account.                                                          |
| `steps(steps, options)`                                                          | Up to 25 actions in order. Stops at the first failure: `failed` is its number, from 1, and `problem` says why. `{ changes: true }` adds what each one changed. |
| `evaluate(script, args, output)`                                                 | A fixed function run in the page with JSON arguments. `output` checks what it returns.                                                                         |
| `fetchJson({ path, method, json }, output)`                                      | A request on the page's origin with its cookies and no redirects. Up to 128 KiB out and 512 KiB back.                                                          |
| `waitForResponse(match, output, trigger)`                                        | The first matching JSON reply the site requests after `trigger` starts, up to 512 KiB.                                                                         |
| `webmcp.list()`, `webmcp.call(name, args, output)`                               | Tools the page itself registers.                                                                                                                               |
| `upload(selector, file)`, `download(selector)`                                   | Base64 in memory. Uploads up to 64 KiB. Downloads up to 512 KiB from same-origin or blob links.                                                                |

`fill` needs the text field itself, not its label. It refuses password, one-time code, payment and
hidden fields.

After a call, its tab stays open for up to 15 minutes and the next call continues from it. The
configured URL resumes the page where the site left it, and any other URL navigates. Set
`fresh: true` beside the account to load the page again. This also happens after a failed handler.

A result does not prove that the site committed a change, so check the site before repeating a
write. `withPageResult` also returns `session`: `saved`, `pending` while the tab stays open, or
`unconfirmed`.

A failed call rejects with a `BrowserError`. Its `step` says what failed, and `busy` is `true` if
other calls kept the profile busy. If a JSON reply does not match its schema, `status` holds the site's HTTP
status. If the browser refuses the account, the call rejects with a `ProviderError` instead.

## Browser Watchers

A Watcher keeps a page open and calls the app when something changes on it. Set `watchers: true`
before linking the account, and add one `browser.watcher` webhook per account slot. This example
emits an event that [MCP clients can subscribe to](../../apps/docs/content/mcp/events.md).

```ts
import { defineApp, event, object, string, type WebhookContext } from "apps";
import { managedBrowserSession } from "apps/browser";

const browser = managedBrowserSession({ url: "https://example.com/", watchers: true });
const requirements = {
  app: { accounts: { browser: browser.provider.many() } },
  events: {
    "page.activity": event({
      description: "A watched page changed. Check the site for new records.",
      payload: object({ source: string() }),
    }),
  },
};
const monitor = browser.watcher(
  "browser",
  { selector: "#inbox", notifications: true },
  async (ctx: WebhookContext<typeof requirements, "app">, activity) => {
    if (activity.gap)
      ctx.events.emit("page.activity", { source: "resync" }, { account: activity.profileId });
    for (const { id, source, occurredAt } of activity.events) {
      ctx.events.emit("page.activity", { source }, { account: activity.profileId, id, occurredAt });
    }
  },
);
export default defineApp(requirements, { webhooks: { monitor } });
```

| Option          | What calls the handler                                                       |
| --------------- | ---------------------------------------------------------------------------- |
| `selector`      | A matching element appears, disappears or changes after the page has loaded. |
| `notifications` | The page calls `new Notification()`.                                         |
| `responsePath`  | A same-origin fetch or XHR request succeeds at this path.                    |
| `socketPath`    | A secure WebSocket on the same host receives a message at this path.         |

Paths match exactly and ignore the query string. Watching notifications does not grant permission
to show them, and Web Push cannot wake a closed page.

A signal has a source, a time and an ID, but not the change itself. Read the page with
`await activity.snapshot()`, or ask the site's API. `activity.gap` is `true` if the handler may have
missed something: after a start, after a pause, or when more than 64 signals were waiting. Opening
the profile or running a tool pauses the Watcher. A crash can lose signals. Retries keep their IDs.

## Live view

**Open browser** shows the profile's page in a tab of your own browser, as video while it moves and
as an exact picture once it stops.

- Smooth video needs HTTPS or localhost. Elsewhere the page updates about every one and a half
  seconds.
- Click in the page to enable sound. Protected media may be silent. Your microphone and camera are
  not forwarded.
- Keys go to the page. Press F6, then Tab, to leave it. Pasted text can hold 8,192 characters.
- A sign-in popup replaces the page until it closes.
- The tab closes after two minutes without activity or 30 minutes in total. Opening the profile
  again ends the previous view.

On a Mac, a Local viewer uses a real browser window, because some sites block a headless browser or
stop working in one. The window stays hidden. Tools run headless, unless that window is open. If a
tool is already working when you open the profile, you join it in the headless browser.

Keep the streaming requests open in a reverse proxy and turn off its buffering. Never log bodies on
viewer routes, because they carry page content and input. Anyone paired with a Local dashboard can
open every local profile, so keep it on loopback.

## Saved profiles

A profile keeps cookies, local storage and IndexedDB, up to 256 MiB, encrypted. A site that rewrites
records often can use several times its live data until Chromium compacts it.

If a save fails, Executor logs why and keeps the last saved profile. A browser crash loses the
changes since the last save. A clean shutdown saves every open profile. Closing the live view while a
tool still works saves cookies and local storage at once, and the rest after the last tab closes. Executor also keeps up to
64 MiB of each profile's cache, so that a cold start does not download the site again.

A profile saved by a newer Browse does not open in one with an older major version.

## Limits and isolation

An organization can have eight profiles open at once. Opening a ninth closes the tab that has been
idle longest, or pauses the newest Watcher if none is idle. One profile runs four calls at once, and
another waits up to 45 seconds for its turn. Never call `withPage` inside another `withPage` on the
same profile. Only one person at a time can open a profile.

Each organization has its own browser process. In it, each account is a separate Chromium profile
with its own cookies, storage, cache and network proxy. A compromised process can affect every
profile open in it. Saved profiles are encrypted per organization, app, account and site, and the
app's identity comes from the account's credential, so an app cannot open another app's profile.

A profile's proxy refuses every host its account does not allow, and the profile opens only after
Chromium has shown that it uses that proxy. While a person on Local has a profile open, the proxy
allows any public site, and rules in the browser hold each tool's tab to its own hosts. Those rules
do not cover WebRTC relays or a WebSocket that a shared worker opens. WebRTC and WebTransport cannot send UDP, so calls do not
connect. Local connects only to public addresses. Keep the Chromium sandbox on.

Grant access only to app code you trust. It can run JavaScript in the page, read the site's data and
act as the user. Expose narrow tools with fixed scripts and checked arguments, and require approval
for writes.

## Local

Install [Executor Browse](https://executor.sh/browse) in Applications on macOS, or at
`/opt/browse/executor-browse` or `~/.local/bin/executor-browse` on Linux. For another location, set
`EXECUTOR_BROWSE_BIN` to its absolute path. It starts on first use.

Profiles are saved in `$EXECUTOR_DATA_DIR/browser`, or in `BROWSER_STATE_DIR` if you set it, and
encrypted with a key derived from Local's own. To approve extra hosts, set `BROWSER_TENANT` to JSON
with `organization`, a 64-character hex `snapshotKey` and `resources`. Changing the key makes saved
profiles unreadable.

To run the browser in its own process, start `node packages/browser/src/main.ts` with
`EXECUTOR_BROWSE_BIN`, `EXECUTOR_BROWSER_SECRET`, `BROWSER_STATE_DIR` and `BROWSER_SNAPSHOT_KEY`.
Give Local the same secret and `EXECUTOR_BROWSER_URL=http://127.0.0.1:8789/mcp`. Generate each
secret with `openssl rand -hex 32`. For Watchers, set `EXECUTOR_WATCHER_ORIGIN` to Local's address.
Never share a state directory between running browsers.

## Self-host

Use the [optional Compose overlay](../../apps/hosted/self-host/README.md#managed-browser).
Organizations share one container, but each has its own browser process, state directory and key.

## Cloud

The [Alchemy stack](../../apps/hosted/cloud/browser/alchemy.run.ts) runs one Linux container per
organization on demand and stops it after 15 minutes without activity. Profiles are stored in R2. A
profile over 64 MiB uploads in parts, so its last changes can be lost if the container stops first.
The production GitHub deploy does not configure the browser, so it stays off there.

- Set `EXECUTOR_BROWSER_URL` to a dedicated HTTPS domain with the path `/mcp`, outside the origins
  apps can visit.
- Set `BROWSER_SNAPSHOT_KEY` to a random 32-byte hex key and `EXECUTOR_BROWSER_SECRET` to a separate
  random secret, both as Worker secrets. Saved profiles cannot be read without the snapshot key.
- Give the API and AppData Workers the same `EXECUTOR_BROWSER_URL` and `EXECUTOR_BROWSER_SECRET`.
- For Watchers, set `EXECUTOR_WATCHER_ORIGIN` on the browser stack to the HTTPS origin that serves
  Executor's `/api/webhooks`.
- To approve extra hosts, set the `BROWSER_TENANTS` secret to a JSON array of
  `{ organization, snapshotKey, resources }`. Its `snapshotKey` replaces the one derived for that
  organization.

Rotating the relay secret closes open profiles. Rotating the snapshot key also drops their unsaved
changes. Deploy the Worker and the container together, because an older Worker refuses saves from a
newer container.

Deploying needs Docker with Linux amd64 support and Cloudflare credentials. Review the plan first,
and check who owns an existing R2 bucket before adopting it.

```sh
bun run --cwd apps/hosted/cloud/browser plan
bun run --cwd apps/hosted/cloud/browser deploy
```

The container has no direct internet access. The Worker's
[HTTPS interceptor](https://developers.cloudflare.com/containers/api/durable-object-container/#interceptoutboundhttps)
terminates TLS, so it can see site traffic, and allows only the organization's active origins.

Before enabling access, check on the target account that the Chromium sandbox is on, blocked
destinations and redirects are refused, organizations reach only their own container, and a profile
survives a cold start.

## Updating Browse

1. Get a published build, or follow Browse's
   [build instructions](https://github.com/UsefulSoftwareCo/executor-browse/tree/main/browser/chromium#build-and-verify).
2. Run the tests against it, and check isolation again.
3. For Cloud and self-host, set `BROWSE_URL` and `BROWSE_SHA256` in the [Dockerfile](Dockerfile) to
   the Linux bundle.

## Tests

With `EXECUTOR_BROWSE_BIN` set, run from the repository root:

```sh
bunx --no-install vitest run --config playground/browser-session/vitest.config.ts
```

The managed and shared tests need access to example.com, example.net and example.org. To run them in
the image that Cloud and self-host use, with Docker:

```sh
node ci/scripts/browser-container-tests.ts
```

## Read the code

- `src/host.ts`: starts the service for Local and self-host, with one runtime per organization.
- `src/server.ts`: the endpoint Executor calls.
- `src/policy.ts` and `src/proxy.ts`: which hosts a profile may reach, and the proxy that enforces it.
- `src/runtime.ts` and `src/browse.ts`: open profiles and the Chromium process.
- `src/live-profiles.ts` and `src/tab-limits.ts`: the tabs of a profile and the hosts each may reach.
- `src/tool-tabs.ts`, `src/primitives.ts`, `src/step-report.ts` and `src/direct.ts`: pages and direct
  requests for tools.
- `src/state.ts`: saving and encryption.
- `src/viewer-tabs.ts` and `src/stream.ts`: the live view.
- `src/watch-tabs.ts` and `src/watcher-delivery.ts`: Watchers and their callbacks.
