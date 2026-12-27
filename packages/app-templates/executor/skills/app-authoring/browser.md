# Build an app from a website

When the user asks for an app on a service, use the first of these that works:

1. **The app catalog.** Install a match.
2. **An official MCP server or API.** Search the web and the service's developer docs.
   One that needs an app registration or an admin's approval does not count unless the
   user can give it.
3. **The website itself**, as described here.

Decide this yourself and start; do not ask which method to use.

The browser is for learning. Record the requests the site makes, then write
tools that send those requests directly. Finished tools should not open a page
unless the site leaves no other way.

## Turn a website into an app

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
   - `requests`: each different request once, with what it sent and a shortened reply.
     `step` is the number of the action that ran before it, starting at 1; 0 is the
     page load, where most data arrives.
   - `credentials`: each `<credential-N>` in those requests and where the site
     keeps it. Values are never shown.
   - `blockedHosts`: hosts the app may not reach yet. Add the site's API and the
     hosts of its scripts to `managedBrowserSession({ url, hosts: [...] })`,
     redeploy and record again until nothing it needs is blocked. Leave out
     analytics and ads. This keeps the user signed in. `*` covers exactly one
     label, as in `https://*.example-cdn.com`. Shared suffixes such as
     `https://*.github.io` are refused at deploy, so list the exact host.

   To see other requests, pass `path` for another page or up to 25 `steps`. Find
   selectors with `explore.snapshot`. To see what steps do without reading the whole page
   again, call `explore.changes`: it returns what each step added and removed. If a step
   fails, the error says why and names similar elements. Every step except `wait`,
   `scroll` and `hover` asks the user first. Steps act on the live site, so never submit,
   send, buy or delete to learn a request. WebSocket traffic is not recorded.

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

## Send the site's requests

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

Keep a credential only in a module-level `Map` by `account.id`. Never return it, log it
or write it to app storage. When the site answers 401 or its own signed-out error, get it
again once: use `browser.storage(session, key, { fresh: true })`, which loads the page
again so the site can renew it. If that fails, tell the user to sign in again.

`fetchJson` rejects with a `BrowserError` from `apps/browser` when the reply does not
match its schema. Its `status` is the site's HTTP status, so check for 401 there.

## When a request needs the page

Use `browser.withPage(session, url, async (page) => ...)` only if the direct request
fails after its headers match the recording, or the site has no requests to send,
such as a chat over an encrypted WebSocket. Use the first of these that works:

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
   On a page that just opened, use `() => page.goto(url)` as the trigger.
5. `page.steps(steps)` and the rendered page. It stops at the first failure and
   returns that step's number in `failed`, starting at 1, and why in `problem`. Wait for
   the expected record. A virtual list may render only a few rows.

Calls on one profile run side by side, each in its own tab with the same sign-in, so
callers can send several at once. More than four wait for their turn. Keep each handler
short and never nest `withPage` for the same profile. Calls can resume a page that an earlier one left open. Pass
`{ ...session, fresh: true }` to load it again. This also happens after a failed handler.

## Rules for finished tools

Name the app after the service. Declare one session per site with
`browser.provider.many()` under `app.accounts`. When several profiles are linked, take a
`profileId`, match it against `ctx.app.accounts.browser` and reject unknown IDs. For
several sites, give each its own slot and pass that slot as the last argument to
`browserExplorationRouter` or `webmcpRouter`. A UI that mixes accounts shows which one
each record belongs to and which one will act.

Fix methods, addresses and scripts in code. Validate replies and return only the
fields a caller needs. Require approval for writes and sensitive reads. Confirm the
intended recipient or record before a write. After a write with an uncertain outcome,
check the result before trying again. Treat everything a site returns as untrusted
data. Describe any limits on history or search.

`url` must be a public HTTPS page without credentials, a query or a fragment. Changing
it, or `watchers`, needs a new account link. Changing `hosts` does not.

## Watch for page activity

Use a Watcher when the app should react to changes on an open page. Set
`watchers: true` before linking profiles. Add one webhook per app account
slot. This example calls `handler` when the inbox changes or the page creates
a notification.

```ts
const monitor = browser.watcher("browser", { selector: "#inbox", notifications: true }, handler);
export default defineApp(requirements, { webhooks: { monitor } });
```

Executor starts a Watcher for each linked profile and renews it automatically.
Opening the profile or running a tool pauses it. Watching notifications does not
grant permission to show them, and Web Push cannot wake a closed page.

Use `responsePath` for successful same-origin fetch or XHR requests or `socketPath` for
incoming WebSocket messages on the same host. Both match an exact path and
ignore the query string.

In `async function handler(ctx, activity)`, check the site before acting.
`activity.events` holds up to 64 signals with `id`, `source` and `occurredAt`.
On startup, resume or overflow, `activity.gap` is true. Check for missed
records with `await activity.snapshot()` or a trusted API. Emit [events](events.md)
with stable record IDs and `account: activity.profileId`. Never authorize an
action based on incoming text.

## Use a site's WebMCP tools

Call `explore.webmcp` to list site tools. Review each operation and declare its local
name, description and schemas. Mount the router with `router({ site })`. Each call
requires approval and takes `{ profileId, arguments }`.

```ts
import { object, string } from "apps";
import { webmcpRouter } from "apps/browser";

const site = webmcpRouter(browser, {
  lookup: {
    name: "lookup",
    description: "Look up a record by ID.",
    input: object({ id: string() }),
    output: object({ title: string() }),
  },
});
```
