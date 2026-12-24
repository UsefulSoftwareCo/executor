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
2. Choose **Open browser** on the account you want. Check the site in the window
   title. Sign in on the site if needed. Keep passwords and codes out of chat
   and tool inputs.
3. Close the window before running a tool with that account. The tool can use
   the site's cookies, local storage and IndexedDB. It cannot control the tab
   you opened.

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

Pages and direct requests can reach these hosts, and the sign-in form lists them.
Changing them keeps linked accounts and signed-in profiles. Direct requests send
the profile's cookies only to hosts on the declared site's own domain. A profile can
also hold a login for the identity provider the person used, and an app cannot
reach that by declaring the provider's host.

In the embedded local web viewer, a human signing in to a browser
profile can follow public HTTPS redirects and load sign-in resources without
adding identity providers to the app. Check the site in the browser tab title.
A sign-in popup replaces the page until it closes, or until the person selects
**Close popup**. Close the tab to save the profile automatically. Tool calls cannot take over a live viewer.
On macOS this sign-in runs in a real browser window, because some sites refuse a browser
that has none. Executor keeps that window hidden until the sign-in ends. Tools still run
without a window.
No public access is granted to watchers or tools. By default a separate restricted
browser process opens the saved profile for tool calls. In shared-browser mode the
profile's own proxy opens for the viewer and closes with it, which cuts any
connection the page left behind. Other profiles keep their own rules throughout.
Hosted viewers stay on the declared site and the hosts approved for it.

Tool navigation stays on the declared URL's origin. An operator can approve more
hosts through tenant `resources` entries scoped to an exact app ID and URL:
`{ "app": "app_example", "url": "https://example.org/", "hosts": ["https://cdn.example.org"] }`.

## Building tools with a managed page

Use a separate development app to explore a site. Mount
`browserExplorationRouter(browser)` under a name such as `explore`.
The router reads `app.accounts.browser` by default. Pass a different slot name
as the last argument to `browserExplorationRouter` or `webmcpRouter` if needed.

1. Call `explore.profiles` and choose a linked account.
2. Pass its `profileId` to `explore.network` to record the site's requests. Use
   `snapshot`, `screenshot` or `webmcp` for another view, or `observe` for the
   structure, requests and WebMCP descriptions of one run.
3. Pass `path` to open another page of the site. Add up to 25 steps to reproduce an
   action. Each call starts in a fresh tab. Clicking, filling, pressing and selecting
   ask for approval. A failed step stops the batch. Earlier steps may have changed
   the site. Check before repeating them.

Remove the exploration router before sharing the app. Its results contain the
account's data.

### Recorded requests

`network` returns each different request once, with its `count`, what it sent and a
shortened reply. `step` is the action that ran before it; 0 is the page load.
Values that look like credentials are replaced by names such as `<credential-1>`, and
`credentials` says where the site keeps each one. Detection uses names and formats, so
review the result as private data. `blockedHosts` lists hosts the app has not declared.
WebSocket traffic and redirects are not recorded.

### Send requests without a browser

Once you know which requests a site makes, send them directly. Nothing opens, so
the first call is as fast as later ones.

```ts
const { json } = await browser.fetchJson(
  { account, signal },
  { url: "https://example.com/api/records", form: { query } },
  object({ records: array(string()) }),
);
```

`browser.fetch` returns `{ status, url, headers, text }` instead. Both take `url`,
`method`, `headers` and one of `form`, `json` or `body`. Executor adds the profile's
cookies from its saved session, or from its browser if one is open. It saves renewed
cookies and never returns them. The app sees any token it reads from a response.

`browser.storage(session, key)` reads one `localStorage` value of the declared site from
the saved profile. It opens the page if nothing is saved yet. Pass `{ fresh: true }`
after a site rejects a token, so the page can renew it.

Requests reach the declared origin and the hosts approved for it, over HTTPS and only
at public addresses. Redirects between those hosts are followed. Any other redirect is
returned. Responses are limited to 3 MiB and 25 seconds. A site can still tell these
requests from a browser's, and some refuse them.

### Page methods

Call these methods inside `browser.withPage`.

| Methods                                                                          | Scope                                                                                                                                                   |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `goto`, `waitForSelector`, `click`, `fill`, `select`, `hover`, `press`, `scroll` | Same-origin navigation, CSS selectors, a fixed key list and scroll deltas up to 4000 pixels per axis                                                    |
| `snapshot()`, `screenshot()`                                                     | Bounded DOM roles, names and selectors or a viewport JPEG. Snapshots omit form values.                                                                  |
| `network.list()`                                                                 | Set `observeNetwork: true` beside the account and signal to record from navigation onward. Returns up to 120 different requests with shortened replies. |
| `fetchJson(request, output)`                                                     | Relative path on the current origin, fixed headers, session cookies, no redirects. Returns status and schema-checked JSON. Responses up to 512 KiB.     |
| `webmcp.list()`, `webmcp.call(name, args, output)`                               | Native main-document tools via CDP, with schema validation on calls. A supported browser can report an empty list.                                      |
| `upload(selector, file)`, `download(selector)`                                   | Base64 in memory. Uploads up to 64 KiB. Downloads up to 512 KiB from direct same-origin or blob links. No machine paths or form downloads.              |

For `fill`, select the editable control directly. Labels and their children cannot stand in for a form control.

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

Local Executor loads this package in its own Node process. Install a verified
[Executor Browse](https://executor.sh/browse) build in Applications on macOS or
at `/opt/browse/executor-browse` or `~/.local/bin/executor-browse` on Linux.
For another location, set `EXECUTOR_BROWSE_BIN` to its absolute path.
Start Local Executor as usual. It opens a private loopback listener with a
random per-start secret for the app sandbox. Chromium starts on first use.
Without a detected executable or configured service the feature stays off.

Snapshots default to `$EXECUTOR_DATA_DIR/browser`. Local derives their key from its
encryption key. To approve extra resource hosts, set `BROWSER_TENANT` to JSON with
`organization`, a 64-character hex `snapshotKey` and the `resources` entries described
above. Changing the key makes saved profiles unreadable. To migrate an existing standalone installation, stop the old
service first, keep its `BROWSER_STATE_DIR` and `BROWSER_SNAPSHOT_KEY` or full
`BROWSER_TENANT` configuration, and unset both relay settings below.

An external service can still override the embedded runtime. Set
`EXECUTOR_BROWSER_URL=http://127.0.0.1:8789/mcp` and `EXECUTOR_BROWSER_SECRET` on
Local. Run `node packages/browser/src/main.ts` with the same relay secret, the
executable and state paths, and a persistent snapshot key. Generate each secret
independently with `openssl rand -hex 32`. Never share a running state directory.

## Self-host

Use the [optional Compose overlay](../../apps/hosted/self-host/README.md#managed-browser).
The container uses the same runtime and keeps separate browser processes, snapshot
directories and encryption keys for each organization.

## Watcher callbacks

Local Executor and the self-host Compose overlay set up callbacks automatically.
On Cloud, set `EXECUTOR_WATCHER_ORIGIN` on the browser stack to the HTTPS origin
that serves Executor's `/api/webhooks` route. A standalone browser service
needs the same setting and accepts HTTP on loopback. Apps cannot choose where
Executor sends callbacks.

## Viewer streaming

The dashboard checks the session, app and tab ID on each request. On Cloud
the user needs app access. A paired Local dashboard can open all configured
local profiles. Keep it on loopback and disable development pairing shortcuts.

**Open browser** opens the selected profile in a tab in your current browser.
Click inside the viewer to enable sound. Mouse movement, held buttons and held keys
reach the page as they happen, so hover menus and text selection work.

## Streamed viewer

Local, Cloud and self-host stream the selected tab to the dashboard by default.

The dashboard draws the page itself. Browse sends the draw commands of each layer that
changed, and each font and image once. CanvasKit replays them on the viewer's graphics
card, so text is sharp at any size and scrolling sends little more than new positions.

Some content has no draw commands: video, canvas, frames from other sites, blurs, and
layers that CSS moves or fades. A temporary extension captures the tab and encodes one
rectangle around those parts as H.264 or VP8. The dashboard decodes it with WebCodecs and
shows it only where it is needed. When that part stops moving, a lossless picture of it
follows. Capture runs only while the page has such content. Starting or stopping it can
interrupt sound for a moment. WebCodecs needs HTTPS or localhost. Without it, these parts
update about once every one and a half seconds.

Draw commands need a Browse build with
[executor-browse #32](https://github.com/UsefulSoftwareCo/executor-browse/pull/32). An
older build works the same way, except that its rectangle is the whole page.

CanvasKit has to read what this version of Chromium writes. When Browse moves to a new
Chromium, check the viewer and update `canvaskit-wasm` with it.

Resizing the window or moving it to a display with a different pixel density updates the
same stream. Browse renders up to two pixels per CSS pixel on each axis within a 4K pixel
budget. A 3840 × 2160 window at 1× gets the full layout.

After sending, up to twenty times a second, Executor asks the viewer to answer. While an
answer is late, drawing and encoding pause, then continue with the newest state. Old
frames therefore do not queue up on a slow connection. The encoder lowers its bitrate
when delivery slows or the encoder or decoder falls behind, and raises it again as
playback recovers, up to 20 Mbps.

Drawings and pictures always travel over HTTP. WebRTC carries
ordered input and audio when available. Without a peer connection, the dashboard
sends input over HTTP and receives PCM audio on the same stream. Input that
arrives during one request goes together in the next, and mouse movement waits for a
click or key, except on Local. Pages receive every position the mouse passed through,
at full precision. Protected media may be
silent. The viewer
does not forward the microphone or camera.

Keep streaming requests open and disable proxy buffering. The dashboard renews
access every ten seconds. A lost heartbeat closes the stream within 26 seconds.
The tab expires after two minutes without activity, after 30 minutes total or
when its grant expires. Reopening the viewer invalidates the old connection.

Never enable body logging on viewer routes. Frames, audio, signaling credentials and
input pass through the host.

### Cloud WebRTC

Cloud streams over HTTPS by default. To enable WebRTC, configure a dedicated TURN
server with one public relay IP, TLS on port 5349, TURN REST shared-secret
authentication, per-user quotas and relay permissions limited to the server’s own
relay address and port range. Block private, metadata and unrelated destinations.
The relay must support connections between allocations on the same server. Use a
DNS-only hostname reachable by Workers TCP sockets and browsers. Set
`BROWSER_TURN_HOST` and `BROWSER_TURN_SECRET` (at least 32 characters) together
when deploying the browser stack. Keep the shared secret in the Worker.
The Worker issues separate short-lived credentials for each end and connects
the container to this fixed TURN endpoint over an authenticated WebSocket tunnel.
Container internet access stays disabled. Verify TLS, relayed sound,
data-channel input and fallback in staging before enabling users.

## Cloudflare staging

The [Alchemy stack](../../apps/hosted/cloud/browser/alchemy.run.ts) runs one
Durable Object per organization. The Worker checks the host and grant before
routing a request. The Durable Object starts a standard-2 Linux container on
demand. The image runs as a non-root user and pins Executor Browse 0.2.7 by
SHA-256. Playwright uses a private Chrome DevTools Protocol (CDP) pipe.

### Configure the browser stack

- Set `EXECUTOR_BROWSER_URL` to a dedicated HTTPS domain with the path `/mcp`.
  Keep the domain out of the origins apps can visit. Alchemy derives the
  domain and `BROWSER_ORIGIN` from this URL. It disables workers.dev and
  preview URLs.
- Set `BROWSER_SNAPSHOT_KEY` to a persistent random 32-byte hex key and
  `EXECUTOR_BROWSER_SECRET` to a separate random secret. Store both as Worker
  secrets. Keep them out of source and command arguments.
- Give the API and AppData Workers the same `EXECUTOR_BROWSER_URL` and
  `EXECUTOR_BROWSER_SECRET`. For Watchers, set the [callback origin](#watcher-callbacks).

The Worker derives a snapshot key for each organization. Keep the snapshot key stable. If you rotate the
relay secret, the next authenticated request closes active profiles. Reopen
the viewer after rotation.

To approve extra resource hosts for an organization, set the `BROWSER_TENANTS`
secret to a JSON array of `{ organization, snapshotKey, resources }`. An entry's
own `snapshotKey` replaces the derived one.

### Deploy and verify

Use Docker with Linux amd64 support and Cloudflare credentials. From the
repository root, review the plan before deploying. Alchemy manages the image,
Durable Object, SQLite migrations, secrets, domain and private R2 bucket.
Check ownership before adopting an existing bucket.

```sh
bun run --cwd apps/hosted/cloud/browser plan
bun run --cwd apps/hosted/cloud/browser deploy
```

The container has no direct internet access. The
[HTTPS interceptor](https://developers.cloudflare.com/containers/api/durable-object-container/#interceptoutboundhttps)
terminates TLS and can see site traffic. It allows the organization's active
origins and handles authenticated snapshot requests. The browser proxy
restricts each profile further. Use Cloudflare synthetic DNS only inside
the container. Local Executor resolves and pins
public IPv4 and IPv6 addresses.

Before enabling access, verify the Chromium sandbox, TLS interception,
redirects, blocked destinations, organization routing, revocation, cold
starts and R2 recovery on the target account. The stack pins Alchemy beta.88
for [Durable Object scheduling](https://developers.cloudflare.com/containers/configuration/scheduling-policy/).
Test that scheduling works on the target account. Docker's default seccomp
profile can block Chromium namespaces. For local Docker tests, use
[Playwright's seccomp profile](https://playwright.dev/docs/docker) and keep
the sandbox enabled.

## Session recovery

Profiles preserve cookies, local storage and IndexedDB values such as
`CryptoKey` and `Blob`. Older snapshots may require a new sign-in. Local and
Cloud accept up to 256 MiB of site storage files per profile. Files are compressed
before they are encrypted. Cloud stores snapshots in R2. It uploads one over 64 MiB
in parts and switches to them in a single step, so an interrupted upload leaves the
last saved snapshot in place. A site that rewrites records often can use several times its live data on
disk until Chromium compacts it, and that space counts.

If a save fails, Executor logs the step and cause, deletes the open profile and keeps
the last saved snapshot. The next launch starts from that older state. The deleted
profile is unencrypted, so it is never left on disk for recovery.

`withPage` returns the handler result even when closing the managed tab fails.
Managed calls retain the tab automatically for up to 15 minutes. After a handler
fails, the next call loads the page again, so it never sees a half-finished page.
If the page was still loading when the handler gave up, the next call continues that
load once instead.
Calls on the same profile get new handles. The configured URL resumes the live
app after same-origin redirects; explicit deep links navigate the existing tab.
Viewer, network observation and watcher sessions remain separate.
Timers and sockets can continue between calls.
The idle timer starts when a call ends, independently of the active
handle timeout. Grants and capacity can shorten it. Persistence is `pending` until the tab
is retired. Do not rely on reuse for correctness or for background activity;
use a Watcher for that.

Use `withPageResult` for `{ result, session }`. A confirmed checkpoint reports
`saved`, a profile waiting for its sibling tabs reports `pending`, and a failed
or timed-out close reports `unconfirmed`. Check the site before repeating any
external effect. A successful handler alone cannot prove a site committed a change.

Executor also keeps each profile's HTTP and compiled-script cache between browser
restarts, so a cold start does not download the site's assets again. The cache is
encrypted like the snapshot, holds up to 64 MiB and is erased with the profile. A
missing or damaged cache only makes the next start slower. Local and
self-host keep it beside the snapshot.

A Cloud container loses its disk whenever it stops, so Cloud also uploads the cache
to R2 as `<snapshot>.cache` after it saves the profile. A new container downloads it
while the browser starts and continues without it after five seconds. A failed upload
or download never fails a call or a save.

Cloud stages encrypted state on the container filesystem before uploading it.
It retries the same conditional write up to twice and checks the ciphertext on
version conflicts. Reopening retries outstanding writes before loading state.
A conflicting version blocks recovery. Losing the container filesystem before
upload finishes can lose that checkpoint. Only the remote copy survives eviction.

## Lifecycle and security

The host forwards authenticated POST requests to the reserved browser MCP
host. It supplies the app ID after resolving the account credential. An app
cannot switch profiles by passing a different identity or tab ID.

Each account has a separate storage partition. Executor uses the organization,
app, profile and site permissions to identify and encrypt its saved data.
Live tabs and session storage disappear when the browser exits.

By default, profiles in one organization share a Browse process when they
allow the same HTTPS origins. On Local, each profile has its own process. Profiles with
watchers enabled also use a dedicated process in this mode so that an indefinitely
renewed tab cannot delay another account's save or hold its partition slot. The proxy
enforces one set of permissions per process. Profiles with different permissions
run in separate processes. Never share a process across organizations. A
browser compromise can affect the whole organization.

An organization can have up to eight active profiles, each with one tab.
Tool calls on the same profile run one at a time in the order they arrive. A call
waits up to 45 seconds for its turn, then fails with a `BrowserError` whose `busy`
is `true`. A call fails at once while someone has the profile open in a viewer.
Never call `withPage` for a profile inside another `withPage` on that profile.
Closing a tab releases it for the next tool. Its partition stays in memory
and counts toward the process limit of eight until the last tab closes.
Chromium then writes the files and Executor encrypts each profile separately.
A crash before then can lose changes. A clean shutdown saves active sessions.
On Cloud the Durable Object stops the container after 15 minutes of inactivity.

The macOS build uses Browse's Executor CDP domain. The pinned Linux build uses the
internal shell tab API with the headless Ozone backend and tab-scoped CDP cookie commands.
Keep the Chromium sandbox enabled and verify partition isolation after changing builds.

Grant access only to trusted app code. It can evaluate JavaScript, extract allowed site
data and act on the user's behalf. Expose narrow tools with fixed scripts and validated
arguments. Require approval for mutations. Declared origins
cover frames, popups, workers, WebRTC and secure WebSockets: the profile's proxy refuses
every other host. WebRTC and WebTransport cannot send UDP, so calls do not connect. An
agent's tool keeps working on the page it opened, and up to four popups can stay open
beside it. Executor adds nothing of its own to a page’s global objects, except while a
Watcher waits for notifications or WebSocket messages. Service workers run, except while an agent observes the network.

## Managed Chromium build

Shared-browser mode runs profiles with different site permissions as separate partitions
of one browser. **It becomes the default once
[executor-browse #32](https://github.com/UsefulSoftwareCo/executor-browse/pull/32) ships
in the published builds.** Until then it needs a custom Browse binary, so leave
`BROWSER_PARTITION_PROXIES` unset. Setting it to `1` requires verified routing. A failed
probe refuses the profile before it loads a website.

`shared.test.ts` covers sign-in, video and saving in this mode. On a published build it
stands in for the missing proxies and checkpoints, so it cannot prove isolation between
partitions or IndexedDB checkpoints. Run it on the patched build before changing the default.

1. Use a verified Browse binary that includes [per-partition proxies and IndexedDB checkpoints](https://github.com/UsefulSoftwareCo/executor-browse/pull/32).
   Browse maintains the [build instructions](https://github.com/UsefulSoftwareCo/executor-browse/tree/main/browser/chromium#build-and-verify)
   and [release process](https://github.com/UsefulSoftwareCo/executor-browse/tree/main/release/browser).
2. Set `EXECUTOR_BROWSE_BIN` to the packaged executable and run the managed and shared tests below
   with `BROWSER_PARTITION_PROXIES=1`. The cross-site test closes one profile, verifies
   its encrypted checkpoint, interrupts the browser while a sibling is open and restores
   the first profile's cookie, local storage, key and blob.
3. For Local, set the same variables on the Local Executor process. For Cloud, pin the verified
   Linux bundle URL and SHA-256 in the deployment Dockerfile (`BROWSE_URL` and
   `BROWSE_SHA256`) and set `BROWSER_PARTITION_PROXIES="1"` on the browser Worker.
   Changing the flag drains the previous Container before replacing it. To roll back,
   remove the flag and retain a compatible browser major version.

Each organization starts with one browser on demand. Each browser has eight single-use
partition IDs. Each maps to its own loopback proxy for the browser's lifetime.
Each proxy starts closed and only accepts the assigned origins once a randomized
request reaches the expected listener. The default partition has no working proxy.
Tabs enforce their own navigation and worker policy. A new account starts
another browser if all eight IDs are used and an existing tab still needs the old browser.
Reopening an account uses the existing partition until that browser exits.

Closing a profile while another is open checkpoints cookies, local storage and the
default first-party IndexedDB buckets of the exact origins an app allows. Storage under
wildcard hosts or sites visited during sign-in, apart from cookies, is saved once the
last tab closes. Browse snapshots each bucket
on its own storage sequence and rejects a busy bucket. Interim checkpoints retain
previously saved File System and WebStorage files. Changes to those files are durable
only after the last tab in that browser closes. A clean shutdown captures all native
files. Chromium releases the partitions together on exit.

## Live verification

With `EXECUTOR_BROWSE_BIN` set, run from the repository root.

```sh
bunx --no-install vitest run --config playground/browser-session/vitest.config.ts
```

The managed and shared tests need access to example.com, example.net and example.org.
They use temporary state to check access, interaction,
encrypted restart recovery and profile isolation. An intercepted HTTPS fixture exercises
native WebMCP, network metadata, cookie-authenticated JSON, UI controls and file transfers.
The Watcher test checks signed callbacks, retries, replay rejection and
recovery after a tool closes its tab.
