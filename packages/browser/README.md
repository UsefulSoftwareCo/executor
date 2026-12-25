# Managed browser

An app can use Executor Browse to read a page, run a tool on a website or
[watch for changes](#browser-watchers). Each linked account has its own browser
profile. Everyone who can use the app shares the accounts its editors link.

This preview supports reviewed apps on Local Executor, Executor Cloud and
self-host. Use the exact [apps](../apps/README.md) version your host runs.
Apps on the 2.x framework are outside this preview.

## Shared browser profiles

Use `managedBrowserSession` from `apps/browser`. Set `url` to the public
HTTPS page the app should open. Leave out credentials, query strings and
fragments. Declare one app account slot per site. Use `provider.many()` to
let editors link several profiles for the same site.

This app lists the profiles linked to the site. Its second tool asks for
approval, then reads the page title with the selected account.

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

### Open a profile

1. In **Accounts**, find **App accounts**. Choose **Connect new account** and
   name the profile. Use the checkboxes to choose which profiles the app can use.
2. Choose **Open browser** on the account you want. Check the site in the tab
   title and sign in if needed. Keep passwords and codes out of chat and tool
   inputs.
3. Close the window before running a tool that opens a page with that account.
   The tool can use the site's cookies, local storage and IndexedDB.

Closing the window saves the profile. Executor then opens the site for tools and keeps it
ready for 15 minutes, so the next call starts quickly. That page can reach only the hosts
the app declares, even if the window could reach more. Executor skips this if eight
profiles are open or a Watcher uses the profile.

An agent that can edit the app can create an empty profile with
`appAccounts.appBrowserProfile` and look at the public site before anyone signs in.

**Open app** and **Install as app** open the app's custom UI. An app can use
browser profiles without a custom UI.

Unlinking a profile or deleting an app leaves saved data in place. A running
tool can keep access until its credential expires. Deleting the account closes
its tabs and erases its saved profiles. Deleting an organization erases all its
profiles. If the browser service is unavailable, cleanup retries when it returns.
To revoke a session at the site itself, sign out there or revoke the device.

### Allow access to a site

Declare one HTTPS URL. Changing it requires a new account link.
Renaming the app or provider leaves site access unchanged.

List other hosts the site needs in `hosts`, such as its API and script hosts:

```ts
const browser = managedBrowserSession({
  url: "https://app.example.com/",
  hosts: ["https://api.example.com", "https://*.example-cdn.com"],
});
```

`*` stands for exactly one label: `https://*.example-cdn.com` covers `a.example-cdn.com`,
but not `a.b.example-cdn.com` or `example-cdn.com`. A wildcard on a shared suffix, such as
`https://*.github.io` or `https://*.cloudfront.net`, is refused at deploy. List the exact
host instead.

Pages and direct requests can reach these hosts, and the sign-in form lists them.
Changing them keeps linked accounts and signed-in profiles. Direct requests send
the profile's cookies only to hosts on the declared site's own domain. A profile can
also hold a login for the identity provider the person used, and an app cannot
reach that by declaring the provider's host.

On Local, a person signing in can follow public HTTPS redirects, so the app does not
need to declare identity providers. Tools and Watchers never get this access. On Cloud
and self-host, the viewer stays on the declared site and the hosts approved for it.

A sign-in popup replaces the page until it closes or the person selects **Close popup**.
Closing the tab saves the profile. Tools cannot take over a live viewer.

On a Mac, a Local viewer uses a real browser window, because some sites block a headless
browser or stop working in one. The window stays hidden. Tools run headless.

Tool navigation stays on the declared URL's origin. An operator can approve more
hosts through tenant `resources` entries scoped to an exact app ID and URL:
`{ "app": "app_example", "url": "https://example.org/", "hosts": ["https://cdn.example.org"] }`.

## Building tools with a managed page

Use a separate development app to explore a site. Mount
`browserExplorationRouter(browser)` under a name such as `explore`.
The router reads `app.accounts.browser` by default. Pass a different slot name
as the last argument to `browserExplorationRouter` or `webmcpRouter` if needed.

1. Call `explore.profiles` and choose a linked account. If there is none, create one with
   `appAccounts.appBrowserProfile`.
2. Pass its `profileId` to `explore.network` to record the site's requests. Use
   `snapshot`, `screenshot` or `webmcp` for another view, or `observe` for the
   structure, requests and WebMCP descriptions of one run.
3. Pass `path` to open another page of the site. Add up to 25 steps to reproduce an
   action. Each call starts in a fresh page. Clicking, filling, pressing and selecting
   ask for approval. A failed step stops the batch. Earlier steps may have changed
   the site. Check before repeating them.

Remove the exploration router before sharing the app. Its results contain the
account's data.

### Recorded requests

`network` returns each different request once, with its `count`, what it sent and a
shortened reply. `step` is the number of the action that ran before it, starting at 1; 0 is
the page load. Failed steps use the same numbers. Values that look like credentials are
replaced by names such as `<credential-1>`. `credentials` says where the site keeps each
one: a path, the name directly before the value, or `in its text` if there is no name.
Detection uses names and formats, so review the result as private data. `blockedHosts`
lists hosts the app has not declared. WebSocket traffic and redirects are not recorded.

### Send requests without a browser

Once you know which requests a site makes, send them directly. No page opens.

```ts
const { json } = await browser.fetchJson(
  { account, signal },
  { url: "https://example.com/api/records", form: { query } },
  object({ records: array(string()) }),
);
```

`browser.fetch` returns `{ status, url, headers, text }` instead. `browser.fetchBinary`
returns `{ status, url, headers, base64 }` with the exact bytes, for a PDF, an image or a
ZIP. All three take `url`, `method`, `headers` and one of `form`, `json` or `body`. Passing
two bodies rejects with a `TypeError`. `headers` takes any name except `Cookie`, `Host`,
`Accept-Encoding` and connection headers. Executor adds the profile's cookies from its saved
session, or from its browser if one is open. It saves renewed cookies and never returns
them. The app sees any token it reads from a response.

`browser.storage(session, key)` reads one `localStorage` value of the declared site from
the saved profile. It opens the page if nothing is saved yet. Pass `{ fresh: true }`
after a site rejects a token. This loads the page again, so the site can renew it.

Requests reach the declared origin and the hosts approved for it, over HTTPS and only
at public addresses. Redirects between those hosts are followed. Any other redirect is
returned. Request bodies are limited to 128 KiB, and responses to 3 MiB and 25 seconds. A
site can still tell these requests from a browser's, and some refuse them.

### Errors

A failed browser call rejects with a `BrowserError`. Its `step` says what failed: `profile`,
`connect`, `open`, `origin`, `evaluate`, `request` or `close`. `busy` is `true` if the
profile is in use. If the browser service refuses the account or answers with a server
error, the call rejects with a `ProviderError` instead.

When the reply to `browser.fetchJson`, `page.fetchJson` or `page.waitForResponse` does not
match `output`, `status` holds the site's HTTP status. Use it to notice a 401 and renew a
token:

```ts
if (error instanceof BrowserError && error.status === 401) token = await renew();
```

### Page methods

Call these methods inside `browser.withPage`.

| Methods                                                                          | Scope                                                                                                                                                                  |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `goto`, `waitForSelector`, `click`, `fill`, `select`, `hover`, `press`, `scroll` | Same-origin navigation, CSS selectors, a fixed key list and scroll deltas up to 4000 pixels per axis                                                                   |
| `snapshot()`, `screenshot()`                                                     | Bounded DOM roles, names and selectors or a viewport JPEG. Snapshots omit form values.                                                                                 |
| `network.list()`                                                                 | Set `observeNetwork: true` beside the account and signal to record from navigation onward. Returns up to 120 different requests with shortened replies.                |
| `steps(steps)`                                                                   | Up to 25 actions in order. Stops at the first failure and returns its number, starting at 1, in `failed`.                                                              |
| `fetchJson({ path, method, json }, output)`                                      | JSON request on the current origin with session cookies, fixed headers and no redirects. Sends POST if `json` is set. Requests up to 128 KiB, responses up to 512 KiB. |
| `webmcp.list()`, `webmcp.call(name, args, output)`                               | Native main-document tools via CDP, with schema validation on calls. A supported browser can report an empty list.                                                     |
| `upload(selector, file)`, `download(selector)`                                   | Base64 in memory. Uploads up to 64 KiB. Downloads up to 512 KiB from direct same-origin or blob links. No machine paths or form downloads.                             |

For `fill`, select the text field itself, not its label. Password, one-time code, payment and
hidden fields are refused, and so are elements that are not text fields. `steps` then returns
`refused: true`. If nothing matches in time, `refused` is `false`.

To read a response the site itself requests, pass the action that causes it to
`waitForResponse(match, output, trigger)`:

```ts
const { json } = await page.waitForResponse(
  { path: "/api/history", method: "POST", fields: { channel, cursor: null } },
  object({ messages: array(message) }),
  () => page.click(`[data-channel="${channel}"]`),
);
```

It returns the first match requested after the trigger starts. `path` is exact and
ignores the query string. `fields` compares values in the query, form or top-level
JSON body, where `null` means absent or empty. Set `origin` for another origin the
host permits, such as `https://*.example.com`. Only fetch and XHR responses that the
page's own scripts could read are returned, up to 512 KiB of JSON. It waits
15 seconds by default and up to 60 seconds with `timeoutMs`.

A site often receives its data long before it draws it. On a page that just opened,
use `() => page.goto(url)` as the trigger instead of waiting for the interface. To
collect several responses from one load, start the next wait inside the previous
wait's trigger, because calls on a page run one at a time.

Use `webmcpRouter(browser, tools)` for an explicit mapping of local tool keys
to reviewed site names, descriptions, input and output schemas. It requires approval
for every call. Site descriptions never become app instructions automatically.
The exploration router cannot run arbitrary scripts, send arbitrary HTTP requests,
transfer files or invoke site tools. Trusted app code can do all of these within the
profile's permissions. Review it before granting access.

## Browser Watchers

A Watcher tells an app when something changes on an open page. For example,
an app can watch an inbox, check for new messages and publish an event.
The app needs no polling schedule.

Set `watchers: true` before linking the account. Add one `browser.watcher`
webhook per app account slot. Executor opens the start page for each linked
profile and calls the handler when the page changes.

This example emits `page.activity` when the inbox changes or the page creates
a notification. Replace the URL and selector with the ones for your site.
Subscribe through [MCP events](../../apps/docs/content/mcp/events.md).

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

### Choose what to watch

| Option          | What triggers the handler                                                   |
| --------------- | --------------------------------------------------------------------------- |
| `selector`      | A matching element appears, disappears or changes after `DOMContentLoaded`. |
| `notifications` | The page calls `new Notification()`.                                        |
| `responsePath`  | A same-origin fetch or XHR request succeeds at this path.                   |
| `socketPath`    | A secure WebSocket on the same host receives a message at this path.        |

Both paths match exactly and ignore the query string. Watching notifications
does not grant permission to show them. Some sites skip notifications while
the page is open. Web Push cannot wake a closed page.

### Handle changes

Each signal gives you the source, time and ID. Check the site before acting.
Use `await activity.snapshot()` in the handler to read the watched page, or
query the site's API. For example, use the message ID from the inbox to avoid
processing the same message twice. A signal alone never authorizes a write.

Opening the profile or running a tool pauses the Watcher. Executor resumes it
when the profile is free. The first batch after startup or a pause has
`activity.gap` set to `true`, even if there are no signals. The same flag tells
you when older signals fell out of the buffer. Check for missed records in
either case. The example emits `resync` to ask the subscriber to do that check.

Executor keeps up to 64 signals in memory. A crash can lose them. It groups
repeated signals from the same source within 250 ms and waits 120 ms to batch
nearby changes. Each profile sends one signed callback at a time, at most once
per second. Retries keep the same signal IDs. The app reads the batch through
the linked account and chooses what to publish. To trigger an agent, configure
the subscriber to start a run when it receives the event.

Executor renews the Watcher every five minutes. Unlinking stops delivery.
Without renewal the page expires within twelve minutes.

## Local setup

Install [Executor Browse](https://executor.sh/browse) in Applications on macOS, or at
`/opt/browse/executor-browse` or `~/.local/bin/executor-browse` on Linux. For another
location, set `EXECUTOR_BROWSE_BIN` to its absolute path. Then start Local Executor as
usual. Browse starts on first use. Without an executable, browser accounts are
unavailable.

Profiles are saved in `$EXECUTOR_DATA_DIR/browser`, or in `BROWSER_STATE_DIR` if you set it.
They are encrypted with a key derived from Local's own. To
[approve extra hosts](#allow-access-to-a-site), set `BROWSER_TENANT` to JSON with
`organization`, a 64-character hex `snapshotKey` and `resources`. Changing the key makes
saved profiles unreadable.

To run the browser service in its own process, start `node packages/browser/src/main.ts`
with `EXECUTOR_BROWSE_BIN`, `EXECUTOR_BROWSER_SECRET`, `BROWSER_STATE_DIR` and
`BROWSER_SNAPSHOT_KEY`. Give Local the same secret and
`EXECUTOR_BROWSER_URL=http://127.0.0.1:8789/mcp`. Generate each secret with
`openssl rand -hex 32`. Never share a state directory between running services. Sign-in
through a separate service stays on the declared site and its approved hosts.

## Self-host

Use the [optional Compose overlay](../../apps/hosted/self-host/README.md#managed-browser).
Each organization gets its own browser process, state directory and encryption key.

## Cloud

The [Alchemy stack](../../apps/hosted/cloud/browser/alchemy.run.ts) runs one Durable
Object per organization. It starts a standard-2 Linux container on demand and stops it
after 15 minutes without activity. The image runs as a non-root user and pins its Browse
build by SHA-256.

### Configure the browser stack

- Set `EXECUTOR_BROWSER_URL` to a dedicated HTTPS domain with the path `/mcp`. Keep the
  domain out of the origins apps can visit.
- Set `BROWSER_SNAPSHOT_KEY` to a random 32-byte hex key and `EXECUTOR_BROWSER_SECRET` to
  a separate random secret. Store both as Worker secrets. Keep the snapshot key: saved
  profiles cannot be read without it.
- Give the API and AppData Workers the same `EXECUTOR_BROWSER_URL` and
  `EXECUTOR_BROWSER_SECRET`. For Watchers, set the [callback origin](#watcher-callbacks).
  The production GitHub deploy does not set them, so managed browsers stay off there.
- To approve extra hosts for an organization, set the `BROWSER_TENANTS` secret to a JSON
  array of `{ organization, snapshotKey, resources }`. An entry's `snapshotKey` replaces
  the one derived for that organization.

Rotating the relay secret closes open profiles at the next request. Rotating the snapshot key
also drops their unsaved changes. Deploy the Worker and the container together, because an
older Worker refuses saves from a newer container.

### Deploy and verify

Use Docker with Linux amd64 support and Cloudflare credentials. Run these from the
repository root and review the plan before deploying. Check who owns an existing R2
bucket before adopting it.

```sh
bun run --cwd apps/hosted/cloud/browser plan
bun run --cwd apps/hosted/cloud/browser deploy
```

The container has no direct internet access. The Worker's
[HTTPS interceptor](https://developers.cloudflare.com/containers/api/durable-object-container/#interceptoutboundhttps)
terminates TLS, so it can see site traffic. It allows only the organization's active
origins, and the browser's proxy restricts each profile further.

Before enabling access, check on the target account that the Chromium sandbox is on,
blocked destinations and redirects are refused, organizations reach only their own
container, and a profile survives a cold start. Docker's default seccomp profile can
block Chromium namespaces. For local Docker tests, use
[Playwright's seccomp profile](https://playwright.dev/docs/docker) and keep the sandbox on.

### WebRTC

Cloud sends input and sound over HTTPS by default. To use WebRTC, run a dedicated TURN
server and set `BROWSER_TURN_HOST` and `BROWSER_TURN_SECRET` (at least 32 characters)
together when deploying the browser stack. The server needs:

- a DNS-only hostname that Workers and browsers can reach, with TLS on port 5349
- one public relay IP, and connections between allocations on the same server
- TURN REST shared-secret authentication and per-user quotas
- relay permissions for its own address and port range only

The Worker gives each end short-lived credentials and connects the container to this
server through an authenticated WebSocket. The container still has no internet access.

## Watcher callbacks

Local Executor and the self-host Compose overlay set up callbacks automatically.
On Cloud, set `EXECUTOR_WATCHER_ORIGIN` on the browser stack to the HTTPS origin
that serves Executor's `/api/webhooks` route. A standalone browser service
needs the same setting and accepts HTTP on loopback. Apps cannot choose where
Executor sends callbacks.

## Live view

**Open browser** shows the profile's page in a tab of the browser you are using.
A temporary extension captures the tab and streams it as AV1 video, tuned for sharp text.
Viewers that cannot play AV1 get H.264 or VP8. When the page stops moving, a lossless
picture replaces the video. Starting or stopping the capture can interrupt sound for a
moment.

- **Size.** The page follows the window's size and pixel density, up to two pixels per CSS
  pixel and a 4K picture.
- **Slow connections.** Executor checks how far behind the viewer is. While it is behind,
  the picture pauses, then continues with the newest state. Video quality drops and
  recovers with the connection, up to 20 Mbps.
- **Input and sound.** Both use WebRTC when it is available and HTTP otherwise. Click in
  the page to enable sound. Protected media may be silent. The viewer does not forward a
  microphone or camera.
- **Keyboard and paste.** Keys go to the page. Press F6, then Tab, to leave it. Pasted text
  can hold up to 8,192 characters, and its line breaks never press Enter.
- **HTTPS.** Smooth video needs HTTPS or localhost, because browsers offer WebCodecs only
  there. Elsewhere, the page updates about every one and a half seconds.
- **Access.** The dashboard checks the session, app and tab on each request, and renews
  access every ten seconds. A lost connection closes the stream within 26 seconds. The tab
  closes after two minutes without activity or 30 minutes in total. Opening the viewer
  again ends the previous connection.

Keep streaming requests open and turn off proxy buffering. Never log request or response
bodies on viewer routes, because they carry page content and input. Anyone paired with a
Local dashboard can open every local profile, so keep it on loopback.

## Saved sessions

A profile keeps cookies, local storage and IndexedDB, including values such as `CryptoKey`
and `Blob`. Its files are compressed, then encrypted. A profile can hold up to 256 MiB of
site files. A site that rewrites records often can use several times its live data until
Chromium compacts it, and that space counts.

If a save fails, Executor logs the step and cause, deletes the open profile and keeps the
last saved one. The next start uses that older state. A browser crash before a save loses
the changes since the last one. A clean shutdown saves every open profile.

Executor also keeps up to 64 MiB of each profile's HTTP and script cache, so a cold start
does not download the site's assets again. It is encrypted and erased with the profile. A
missing cache only makes the next start slower.

Cloud stores profiles and caches in R2. A profile over 64 MiB uploads in parts and
replaces the old one in a single step. If the container stops before an upload finishes,
the changes in it can be lost.

### Reused tabs

After a call, the tab stays open for up to 15 minutes, so the next call can continue from
the live page. Timers and sockets keep running in between. Each call gets new handles.
The configured URL resumes the page where the site left it, and any other URL navigates
the tab. Set `fresh: true` beside the account and signal to load the page again. After a
handler fails, the next call loads the page again, unless the page was still loading. Do not
rely on reuse for correctness, or for background work: use a Watcher for that.

`withPage` returns the handler's result even if saving fails. `withPageResult` returns
`{ result, session }`, where `session` is `saved`, `pending` while the tab stays open or
`unconfirmed` if closing failed. A result does not prove that the site committed a change.
Check the site before repeating a write.

## Limits and isolation

An organization can have eight profiles open at once, each with one tab and up to four
popups. Opening a ninth closes the tab that has been idle longest, or pauses the newest
Watcher if no tab is idle. A paused Watcher resumes with `gap: true` once there is room. Calls on one profile run in the order they arrive. A call waits up to 45 seconds
for its turn, then fails with a `BrowserError` whose `busy` is `true`. It fails at once
while someone has the profile open in a viewer. Never call `withPage` for a profile inside
another `withPage` on that profile.

Each organization has its own browser process. In it, each account is a separate Chromium
profile with its own cookies, storage, cache and network proxy, and it unloads when its last
tab closes. A compromised process can affect every profile open in it. Executor identifies
and encrypts saved data by organization, app, account and site permissions, and takes the
app's identity from the account's credential. An app cannot switch profiles by passing
another ID.

On a Mac, a Local viewer has its own process for as long as it is open, because its
[hidden window](#allow-access-to-a-site) cannot be shared.

A profile's proxy refuses every host its account does not allow, and Executor uses a profile
only after checking that Chromium sends its traffic to that proxy. This covers frames,
popups, workers and secure WebSockets. WebRTC and WebTransport cannot send UDP, so calls do
not connect. The browser never writes a download to disk. Local resolves names itself and
connects only to public addresses. Keep the Chromium sandbox on, and check isolation again
after changing the Browse build.

Executor adds nothing to a page's global objects, except while a Watcher waits for
notifications or WebSocket messages. Service workers run, except while an agent records
the network.

Grant access only to trusted app code. It can run JavaScript in the page, read the site's
data and act as the user. Expose narrow tools with fixed scripts and checked arguments, and
require approval for writes.

## Updating Browse

1. Get a published build, or follow Browse's
   [build instructions](https://github.com/UsefulSoftwareCo/executor-browse/tree/main/browser/chromium#build-and-verify).
2. Run the [tests](#tests) against it.
3. For Cloud and self-host, set `BROWSE_URL` and `BROWSE_SHA256` in the
   [Dockerfile](Dockerfile) to the Linux bundle.

A profile saved by a newer Browse does not open in one with an older major version.

## Tests

With `EXECUTOR_BROWSE_BIN` set, run from the repository root:

```sh
bunx --no-install vitest run --config playground/browser-session/vitest.config.ts
```

The managed and shared tests need access to example.com, example.net and example.org.
They keep their state in temporary directories. To run them inside the image that Cloud and
Self-host use, with Docker:

```sh
node ci/scripts/browser-container-tests.ts
```
