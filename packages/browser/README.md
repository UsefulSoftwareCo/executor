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

On Local, a person signing in can follow public HTTPS redirects, so the app does not
need to declare identity providers. Tools and Watchers never get this access. On Cloud
and self-host, the viewer stays on the declared site and the hosts approved for it.

A sign-in popup replaces the page until it closes or the person selects **Close popup**.
Closing the tab saves the profile. Tools cannot take over a live viewer.

On a Mac, Local signs in through a real browser window, because some sites refuse a
browser that has none. The window stays hidden. Tools run without one.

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

Once you know which requests a site makes, send them directly. No page opens.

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

Install [Executor Browse](https://executor.sh/browse) in Applications on macOS, or at
`/opt/browse/executor-browse` or `~/.local/bin/executor-browse` on Linux. For another
location, set `EXECUTOR_BROWSE_BIN` to its absolute path. Then start Local Executor as
usual. Browse starts on first use. Without an executable, browser accounts are
unavailable.

Profiles are saved in `$EXECUTOR_DATA_DIR/browser`, encrypted with a key derived from
Local's own. To [approve extra hosts](#allow-access-to-a-site), set `BROWSER_TENANT` to
JSON with `organization`, a 64-character hex `snapshotKey` and `resources`. Changing the
key makes saved profiles unreadable.

To run the browser service in its own process, start `node packages/browser/src/main.ts`
with `EXECUTOR_BROWSE_BIN`, `EXECUTOR_BROWSER_SECRET`, `BROWSER_STATE_DIR` and
`BROWSER_SNAPSHOT_KEY`. Give Local the same secret and
`EXECUTOR_BROWSER_URL=http://127.0.0.1:8789/mcp`. Generate each secret with
`openssl rand -hex 32`. Never share a state directory between running services. Sign-in
through a separate service stays on the declared site and its approved hosts.

## Self-host

Use the [optional Compose overlay](../../apps/hosted/self-host/README.md#managed-browser).
Each organization gets its own browser processes, state directory and encryption key.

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
- To approve extra hosts for an organization, set the `BROWSER_TENANTS` secret to a JSON
  array of `{ organization, snapshotKey, resources }`. An entry's `snapshotKey` replaces
  the one derived for that organization.

Rotating the relay secret closes open profiles at the next request.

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
The dashboard draws the page itself. Browse sends the draw commands of each layer that
changed, and each font and image once. CanvasKit replays them, so text is sharp at any
size and scrolling sends little more than new positions.

Some content has no draw commands: video, canvas, frames from other sites, blurs, and
layers that CSS moves or fades. For these, a temporary extension captures the tab and
streams one rectangle around them as H.264 or VP8. When they stop moving, a lossless
picture follows. Starting or stopping the capture can interrupt sound for a moment.

Draw commands need a Browse build with
[executor-browse #32](https://github.com/UsefulSoftwareCo/executor-browse/pull/32). With
any other build, the rectangle is the whole page. CanvasKit must be able to read what
Browse's Chromium writes, so update `canvaskit-wasm` when Browse moves to a new Chromium.

- **Size.** The page follows the window's size and pixel density, up to two pixels per CSS
  pixel and a 4K picture.
- **Slow connections.** Executor checks how far behind the viewer is. While it is behind,
  drawing and video pause, then continue with the newest state. Video quality drops and
  recovers with the connection, up to 20 Mbps.
- **Input and sound.** Both use WebRTC when it is available and HTTP otherwise. Click in
  the page to enable sound. Protected media may be silent. The viewer does not forward a
  microphone or camera.
- **HTTPS.** Smooth video needs HTTPS or localhost, because browsers offer WebCodecs only
  there. Elsewhere, video areas update about every one and a half seconds.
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
the tab. After a handler fails, the next call loads the page again, unless the page was
still loading. Do not rely on reuse for correctness, or for background work: use a Watcher
for that.

`withPage` returns the handler's result even if saving fails. `withPageResult` returns
`{ result, session }`, where `session` is `saved`, `pending` while the tab stays open or
`unconfirmed` if closing failed. A result does not prove that the site committed a change.
Check the site before repeating a write.

## Limits and isolation

An organization can have eight profiles open at once, each with one tab and up to four
popups. Calls on one profile run in the order they arrive. A call waits up to 45 seconds
for its turn, then fails with a `BrowserError` whose `busy` is `true`. It fails at once
while someone has the profile open in a viewer. Never call `withPage` for a profile inside
another `withPage` on that profile.

Each account has its own storage partition. Executor identifies and encrypts saved data by
organization, app, profile and site permissions, and takes the app's identity from the
account's credential. An app cannot switch profiles by passing another ID.

A browser process never serves two organizations. On Local, each profile has its own
process. On Cloud and self-host, profiles that allow the same origins share one, except
profiles with Watchers. A compromised process can affect every profile in it.

The process's proxy refuses every host outside those origins. This covers frames, popups,
workers and secure WebSockets. WebRTC and WebTransport cannot send UDP, so calls do not
connect. Local resolves names itself and connects only to public addresses. Keep the
Chromium sandbox on, and check isolation again after changing the Browse build.

Executor adds nothing to a page's global objects, except while a Watcher waits for
notifications or WebSocket messages. Service workers run, except while an agent records
the network.

Grant access only to trusted app code. It can run JavaScript in the page, read the site's
data and act as the user. Expose narrow tools with fixed scripts and checked arguments, and
require approval for writes.

## Sharing one browser

`BROWSER_PARTITION_PROXIES=1` puts all of an organization's profiles in one browser, each
with its own network rules. It is off by default because it needs a Browse build with
[executor-browse #32](https://github.com/UsefulSoftwareCo/executor-browse/pull/32). With
any other build, Executor refuses to open a profile. Set it on the Local process, the
self-host overlay or the Cloud browser stack.

Leave it off on a Mac. The shared browser has a window only if a sign-in opened it, so
sites that refuse a browser without one can refuse the sign-in.

Each browser starts with eight partitions, and each partition has its own loopback proxy
that refuses everything until a profile uses it. A profile that needs a ninth partition
starts another browser. Closing a profile while others are open saves its cookies, local
storage and the IndexedDB data of the exact origins the app allows. Everything else,
including storage under wildcard hosts, is saved when the last profile closes.

To use a new Browse build:

1. Follow Browse's [build instructions](https://github.com/UsefulSoftwareCo/executor-browse/tree/main/browser/chromium#build-and-verify)
   or use a published build that includes the change.
2. Run the [tests](#tests) against it with `BROWSER_PARTITION_PROXIES=1`.
3. For Cloud and self-host, set `BROWSE_URL` and `BROWSE_SHA256` in the
   [Dockerfile](Dockerfile) to the Linux bundle.

A profile saved by a newer Browse does not open in one with an older major version.

## Tests

With `EXECUTOR_BROWSE_BIN` set, run from the repository root:

```sh
bunx --no-install vitest run --config playground/browser-session/vitest.config.ts
```

The managed and shared tests need access to example.com, example.net and example.org.
They keep their state in temporary directories. Without `BROWSER_PARTITION_PROXIES=1`, the
shared tests stand in for the proxies and IndexedDB checkpoints that published builds lack.
They then do not prove isolation between partitions.
