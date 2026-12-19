# Managed Executor Browse

Opt-in preview for reviewed apps on Local Executor, Executor Cloud and self-host. The app-facing
API is `managedBrowserSession()` from `apps/browser`. Use the host's exact framework
version. See [Shared browser profiles](#shared-browser-profiles) for an example.

## Local setup

Local Executor loads this package in its own Node process. Install a verified
[Executor Browse](https://executor.sh/browse) build in Applications on macOS or
at `/opt/browse/executor-browse` or `~/.local/bin/executor-browse` on Linux.
For another location, set `EXECUTOR_BROWSE_BIN` to its absolute path.
Start Local Executor as usual. It opens a private loopback listener with a
random per-start secret for the app sandbox. Chromium starts on first use.
Without a detected executable or configured service the feature stays off.

Snapshots default to `$EXECUTOR_DATA_DIR/browser`. Local derives their key from its
encryption key. To migrate an existing standalone installation, stop the old
service first, keep its `BROWSER_STATE_DIR` and `BROWSER_SNAPSHOT_KEY` or full
`BROWSER_TENANT` configuration, and unset both relay settings below. Preserve
`BROWSER_AUTO_PROFILES=1` to accept site declarations alongside legacy grants.

An external service can still override the embedded runtime. Set
`EXECUTOR_BROWSER_URL=http://127.0.0.1:8789/mcp` and `EXECUTOR_BROWSER_SECRET` on
Local. Run `node packages/browser/src/main.ts` with the same relay secret, the
executable and state paths, and a persistent snapshot key. Generate each secret
independently with `openssl rand -hex 32`. Never share a running state directory.

## Self-host

Use the [optional Compose overlay](../../apps/hosted/self-host/README.md#managed-browser).
The container uses the same runtime and keeps separate browser processes, snapshot
directories and encryption keys for each organization.

## Shared browser profiles

Declare the site's public HTTPS entry page once in the app. Executor supplies the organization,
app ID and linked profile at runtime. The start origin is included automatically. Add only
required HTTPS origins via `origins` and enable `realtime` only if needed. Give each site its own
`provider.many()` slot under `app.accounts`. Changing the start page, origin set or real-time permission
changes the provider and requires linking a new profile. No per-app secret or service restart is required.
For rotating image servers, use `imageOrigins: ["https://*.cdn.example.com"]` after
confirming the CDN belongs to the site. This matches one host label and allows only
credential-free raster image GETs up to 5 MiB without redirects. Keep these hosts out
of `origins` to prevent broader access. Review permission changes before linking a new profile.

```ts
import { array, defineApp, object, query, router, string, type QueryContext } from "apps";
import { managedBrowserSession } from "apps/browser";
import { always } from "apps/operations/approval";

const browser = managedBrowserSession({ startUrl: "https://example.com/" });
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

Editors can
choose **Accounts → App accounts → Connect new account**, name the profile and sign in.
Every person who can use the app can use its linked sessions. Checkboxes control which
profiles are linked. **Open browser** opens the site in the profile on that row.
The dashboard verifies the app link on each interaction. The tool relay gets the selected
account ID from a sealed app credential. The service uses it to isolate storage by
organization, app and profile. An existing invocation can retain a handle until it expires.
Unlinking leaves stored state intact. Sign out before deleting an account and separately
erase its snapshot to remove stored site data.

For a deliberate migration of a local single-profile app only, set `initialAccount` to
the newly linked account ID that should keep the original identity. Everyone with app
access will have access to that session. Leave this unset for a fresh app.

## Sign in through Local or Cloud Executor

Personal token grants remain available for existing deployments. Generate one with
`node packages/browser/grant.ts <private-directory> <organization> <app-id> <identity> <expiry-iso> <https-origin>`.
Keep the tenant configuration private and give the personal account its generated token.
A grant can designate one `startUrl` on an allowed origin. The generator defaults it to
the first origin.
For personal sessions without shared profiles, use one viewer grant per app locally. On Cloud, set `viewerUser` to the Executor user ID
on that user's grant. Each app and user pair can have one viewer. Changing the user starts
a separate snapshot. Rotate the token when reassigning access. A personal grant without a user
cannot open a Cloud viewer. Operators must provision these grants separately from installation.
For legacy personal grants, use the app dashboard URL with `/browser` appended.
**Open app** and **Install as app** launch the app's custom UI when present.

1. For linked profiles select **Open browser** in App accounts. Verify the site in the window title.
   The image is streamed from Executor Browse. Click, scroll, type or scan a site's QR code
   with your phone. Keep sign-in details out of chat and tool inputs.
2. Close the tab or window before switching to tools. The profile keeps cookies, local storage
   and IndexedDB. Executor writes the encrypted snapshot when the last tab sharing that browser closes.
   The service saves the same identity used by the app. Its tools can act as the signed-in
   account. To unlink, sign out on the site or revoke the linked device from your phone.
3. Run an approved tool. While a viewer is open, tools cannot open or drive its tab. The
   dashboard session, app and random tab ID must all match. The tab expires after two minutes
   without viewer heartbeats, frames or input, after 30 minutes total or at grant expiry, whichever comes first.
   A missed close may delay tool access until expiry. A crash can lose recent changes. The underlying site's device authorization may persist.

Cloud requires an authenticated dashboard session with app access and a matching grant.
A paired Local dashboard has access to every configured local viewer. Keep it on loopback and use a built server without development pairing shortcuts.
The viewer does not expose CDP, browser chrome, arbitrary navigation or evaluation to the client.

## Viewer streaming

The signed-in dashboard opens an authenticated media stream. Click inside the viewer
to enable sound. Only the selected tab contributes audio. The viewer supports Web Audio
and media elements which permit capture. Protected media, some cross-origin audio and
sites using their own playback engines may be silent. Microphone and camera forwarding
are unavailable.

Local sends Chromium screencast frames directly over the dashboard connection to
avoid re-encoding video on the same machine. It uses loopback WebRTC for 48 kHz
mono Opus audio and ordered input. Cloud WebRTC also encodes the frames as video.
A short-lived process isolates the native encoder. Browser automation still uses private CDP.
The dashboard renews access every ten seconds. A lost heartbeat closes the stream
within 26 seconds. Changing viewer windows invalidates the previous connection.

Without a peer connection the same authenticated response pushes JPEG frames and
PCM audio, with input sent through the existing dashboard route. Disable buffering
in reverse proxies and keep streaming requests open. This fallback uses more bandwidth
than WebRTC. Older servers support only the original silent frame polling.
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
Container internet access stays disabled. Verify TLS, relayed video and sound,
data-channel input and fallback in staging before enabling users.

For a trusted messaging site, setting `realtime: true` on its declaration enables dedicated workers
and secure WebSockets to allowed hosts. Include the site's specific WebSocket and static asset
hosts in `origins` as HTTPS origins. This mode uses the installed Chromium version with the
standard Chrome user-agent token for site compatibility. It leaves service workers, shared
workers, frames, popups and WebRTC blocked. Only the configured start origin is interactive.
Both modes preserve native IndexedDB values such as CryptoKey and Blob. Older snapshots
may already have lost these values and require a new sign-in. Local and Cloud accept up
to 47 MiB of native files per profile and 64 MiB per encrypted snapshot including encoding
overhead. Cloud stores encrypted snapshots in R2 and rejects writes from stale readers.

## Building tools with a managed page

Mount `browserExplorationRouter(browser, startUrl)` from `apps/browser` under a key
such as `explore` in a restricted development app. It expects `app.accounts.browser`
with `provider.many()`. For another slot, pass its name as the last argument to
`browserExplorationRouter` or `webmcpRouter`. Use the canonical HTTPS start URL, including the trailing slash
for a bare origin. Each tool asks for approval. `profiles` lists linked IDs. Pass one
ID and up to 25 optional steps to `snapshot`, `screenshot`, `network` or `webmcp`.
A call replays its steps on a fresh tab, so keep sequences short and avoid repeated
side effects. The viewer is for human sign-in. Close it before running exploration.
Remove this router before sharing the finished app. Screenshots, visible text,
paths and parameter names may reveal private data.

The default network result includes tentative action matches. A request takes the
current step number at start. The first 300 ms after navigation count as startup until
an action starts. Requests up to 750 ms after an action are marked nearby. Concurrent
or late replies can be unrelated. Only unambiguous search or filter values on recognized
GET routes produce parameter hints. No requests are replayed.

For a preselected GET or POST endpoint, `inspection.level` can request JSON types
(`schema`) or a reviewed sample (`content`). Supported paths are search, lookup,
suggest, suggestions, results, items, products and list with optional /api and version
prefixes. Only the first matching request is considered. Capture is limited to 32 KiB
per body, five levels, two items per array and 96 visited nodes. Unknown keys and
free-form values are omitted. Content needs a two-minute, single-use ticket from
`requestInspection` reviewed via **Open browser** for that profile. Only selected
numeric fields, flags and fixed status, sort and currency values are eligible.
Review decisions live in the service process and expire on restart. The browser
never captures a human viewer session. This gate applies to inspection, while trusted
app code retains its existing page and fetch permissions.

Use the following managed page methods inside a reviewed `withPage` callback.

| Methods                                                                          | Scope                                                                                                                                                                                           |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `goto`, `waitForSelector`, `click`, `fill`, `select`, `hover`, `press`, `scroll` | Same-origin navigation, CSS selectors, a fixed key list and scroll deltas up to 4000 pixels per axis                                                                                            |
| `snapshot()`, `screenshot()`                                                     | Bounded DOM roles, names and selectors or a viewport JPEG. Snapshots omit form values.                                                                                                          |
| `network.list()`                                                                 | Set `observeNetwork: true` beside the account and signal to observe from navigation onward. Returns up to 200 aggregated same-origin fetch/XHR entries without query values, headers or bodies. |
| `fetchJson(request, output)`                                                     | Relative path on the current origin, fixed headers, session cookies, no redirects. Returns status and schema-checked JSON. Responses up to 512 KiB.                                             |
| `webmcp.list()`, `webmcp.call(name, args, output)`                               | Native main-document tools via CDP, with schema validation on calls. A supported browser can report an empty list.                                                                              |
| `upload(selector, file)`, `download(selector)`                                   | Base64 in memory. Uploads up to 64 KiB. Downloads up to 512 KiB from direct same-origin or blob links. No machine paths or form downloads.                                                      |

Use `webmcpRouter(browser, startUrl, tools)` for an explicit mapping of local tool keys
to reviewed site names, descriptions, input and output schemas. It requires approval
for every call. Site descriptions never become app instructions automatically.
The exploration router cannot run arbitrary scripts, send arbitrary HTTP requests,
transfer files or invoke site tools. Trusted app code can do all of these within the
profile's permissions. Review it before granting access.

## Cloudflare staging

1. Use the shared browser stack in `apps/hosted/cloud/browser/alchemy.run.ts`. Set
   `EXECUTOR_BROWSER_URL` to a dedicated HTTPS custom domain with path `/mcp` outside
   website allowlists. The stack derives the domain and `BROWSER_ORIGIN` from this URL.
   Alchemy manages the private, retained R2 bucket. Check ownership before adopting any
   existing bucket. The configuration disables workers.dev and preview URLs.
2. Set Worker secrets `BROWSER_SNAPSHOT_KEY` (a persistent random 32-byte hex key) and
   `EXECUTOR_BROWSER_SECRET` (random relay key). Bind the same relay secret and
   `EXECUTOR_BROWSER_URL` (origin plus `/mcp`) when deploying Executor Cloud's API and AppData workers.
   Avoid placing values in source or command arguments. The Worker derives a separate snapshot key for each organization.
   The optional legacy `BROWSER_TENANTS` array takes precedence for listed organizations.
   Set `automatic: true` on a legacy tenant to allow new apps alongside its static grants.
3. Use Docker with Linux amd64 support. From the repository root run
   `bun run --cwd apps/hosted/cloud/browser plan` with Cloudflare credentials to review the native
   Alchemy plan. Use `bun run --cwd apps/hosted/cloud/browser deploy` to apply the shared stack.
   Alchemy builds and publishes the `browse` image, attaches it to the
   `OrganizationBrowser` Durable Object, manages SQLite migrations and binds the
   Worker secrets, domain and R2 bucket. Keep any existing `BROWSER_TENANTS` secret
   in the deployment environment while legacy grants are needed.
   The browser workspace pins Alchemy beta.88 for native
   [Durable Object scheduling](https://developers.cloudflare.com/containers/configuration/scheduling-policy/).
   The Worker authenticates the host and grant before selecting the named organization DO.
   Each DO starts one standard-2 Linux Container on demand. The image pins Executor Browse
   0.2.7 by SHA-256 and runs as a non-root user. Playwright uses a private CDP pipe.
4. Direct Container internet access is disabled. The [HTTPS interceptor](https://developers.cloudflare.com/containers/api/durable-object-container/#interceptoutboundhttps)
   terminates TLS and can see site traffic. It permits active organization origins and
   handles authenticated snapshot requests internally. Browser contexts also enforce their
   own narrower proxy allowlist. Never enable the Cloudflare synthetic DNS mode on a normal
   network. Local mode resolves and pins public IPv4 addresses.
5. Before enabling users, verify the Chromium sandbox, intercepted TLS, redirects, blocked
   destinations, organization routing, revocation, cold starts and R2 recovery on the target
   account. Docker's default seccomp profile can block Chromium namespaces. For local Docker
   verification use [Playwright's seccomp profile](https://playwright.dev/docs/docker).
   Keep the Chromium sandbox enabled. A successful image build does not prove compatibility
   with Cloudflare's kernel or beta scheduling policy.

## Lifecycle and security

Only authenticated POST requests to the reserved browser MCP host are forwarded. The host
injects the verified app ID after credential substitution. Apps cannot choose a browser by
sending an identity or a tab ID. The service uses a grant's organization, app, identity and
sorted origin set as its storage key and AES-GCM associated data. Session storage and live tabs are ephemeral. A crash or
failed close can lose changes. Verify external effects before retrying any mutation.

By default, profiles in an organization with the same HTTPS allowlist and real-time setting
share one on-demand Browse process. Different policies need separate processes because
the proxy enforces one policy per process. Each account has a separate native storage
partition. Up to eight profiles can be active at once, with one tab per profile.
Closing a tab releases its lease immediately. While another tab shares that process,
the closed profile remains in memory and counts toward the eight partitions per process.
When the last tab closes, Chromium flushes the files and Executor encrypts each profile
separately. A crash before that point can lose changes across that process. A clean
shutdown drains active sessions. The DO sets a 15-minute inactivity timeout.
Never share a process across organizations. A browser compromise can affect the whole
organization.

The macOS build uses Browse's Executor CDP domain. The pinned Linux build uses the
internal shell tab API with the headless Ozone backend and tab-scoped CDP cookie commands.
Keep the Chromium sandbox enabled and verify partition isolation after changing builds.

Grant access only to trusted app code. It can evaluate JavaScript, extract allowed site
data and act on the user's behalf. Expose narrow tools with fixed scripts and validated
arguments. Require approval for mutations. Frames, popups, workers and WebSockets are blocked by default.
Many interactive sites and sign-in flows require these features. Apps using the 2.x framework remain outside this preview.

## Managed Chromium build

The experimental shared mode needs a custom Browse binary on each platform. Leave
`BROWSER_PARTITION_PROXIES` unset for the published builds. Setting it to `1` requires
verified routing. A failed probe refuses the profile before it loads a website.

1. Prepare a clean [Browse checkout](https://github.com/UsefulSoftwareCo/executor-browse/tree/87eafb39efd3e0163a351b35888f279adc8faa3a)
   and [Chromium 156.0.8078.159](https://chromium.googlesource.com/chromium/src/+/cabfd9f86d24cac5d80b14fe5922086df8517f4d).
   Until [Browse PR #32](https://github.com/UsefulSoftwareCo/executor-browse/pull/32) merges, fetch the pinned revision from `refs/pull/32/head`.
   Follow the upstream platform prerequisites, including depot_tools, gclient sync,
   runhooks, GNU patch, Bun and Rust. Use separate macOS arm64 and Linux x86-64 builders.
   On macOS, install the Xcode Metal toolchain with `xcodebuild -downloadComponent MetalToolchain`.
2. From this directory run `chromium/build.sh /path/to/executor-browse /path/to/chromium/src`.
   The script checks both revisions, applies the Browse patch series and builds
   into `out/ManagedBrowse`. Sign and verify release artifacts before distributing them.
3. Set `EXECUTOR_BROWSE_BIN` to the packaged executable and run the managed tests below
   with `BROWSER_PARTITION_PROXIES=1`. The cross-site test closes one profile, verifies
   its encrypted checkpoint, interrupts the browser while a sibling is open and restores
   the first profile's cookie, local storage, key and blob.
4. For Local, set the same variables on the Local Executor process. For Cloud, pin the verified
   Linux bundle URL and SHA-256 in the deployment Dockerfile (`BROWSE_URL` and
   `BROWSE_SHA256`) and set `BROWSER_PARTITION_PROXIES="1"` on the browser Worker.
   Changing the flag drains the previous Container before replacing it. To roll back,
   remove the flag and retain a compatible browser major version.

One organization starts one browser on demand. The browser has eight single-use
partition IDs. Each maps to its own loopback proxy for the browser's lifetime.
Each proxy starts closed and only accepts the assigned origins once a randomized
request reaches the expected listener. The default partition has no working proxy.
Tabs enforce their own navigation, WebSocket and worker policy. A new account starts
another browser if all eight IDs are used and an existing tab still needs the old browser.
Reopening an account uses the existing partition until that browser exits.

Closing a profile while another is open checkpoints cookies, local storage and the
default first-party IndexedDB buckets of allowed origins. Browse snapshots each bucket
on its own storage sequence and rejects a busy bucket. Interim checkpoints retain
previously saved File System and WebStorage files. Changes to those files are durable
only after the last tab in that browser closes. A clean shutdown captures all native
files. Chromium releases the partitions together on exit.

## Live verification

With `EXECUTOR_BROWSE_BIN` set, run from the repository root.

```sh
bunx --no-install vitest run --config playground/browser-session/vitest.config.ts managed.test.ts
```

The managed tests use example.com and temporary state to check access, interaction,
encrypted restart recovery and profile isolation. An intercepted HTTPS fixture exercises
native WebMCP, network metadata, cookie-authenticated JSON, UI controls and file transfers.

To exercise the standalone companion, use disposable instances and set `EXECUTOR_PORT`,
`EXECUTOR_API_KEY`, `SQ_PORT`, `SQ_IDENTITY` and `SQ_TOKEN` in the test environment.
Run the same command with `live.test.ts`. It creates a temporary app and account,
checks approvals, reads a public news site and verifies tab cleanup on success and failure.
