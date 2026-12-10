# A page

An app may have a page: `ui/index.html`, the module it loads (`ui/src/main.tsx`)
and its styles. Executor builds the page at deploy, on every host, and serves it
at the app's address to signed-in members. Nothing needs a shell: a page sent
purely through Executor's MCP tools (`apps.deploy`, `appManagement.deploy`) is
built the same way as one deployed from a terminal, and a page that imports
only what "What a page may import" lists comes out the same on every host.

**On Executor Cloud a page may import only that list** from Effect, React,
`@effect/atom-react` and `apps`. A page that imports anything else from them is
refused by name at deploy, and the active version keeps running: change the
import, or build `ui/` yourself and deploy `ui/dist/` (below, under "Vite, when
the page needs it"). Local and self-hosted Executor build such a page anyway.

```
ui/index.html      <div id="root"></div><script type="module" src="/src/main.tsx"></script>
ui/src/main.tsx    import "apps/theme.css"; import "./style.css"; createRoot(...).render(...)
ui/src/style.css   @import "tailwindcss";
ui/public/         copied as they are to the page's root (robots.txt, favicon.ico)
```

Executor's own build gives the page:

- TypeScript and JSX (React, automatic runtime), imports from the app's
  packages, and code split into chunks;
- CSS imports, and Tailwind v4: `@import "tailwindcss";` in a stylesheet, with
  no Tailwind package, config file or build script;
- `apps/page` and `apps/theme.css`;
- `ui/menubar.html` and `ui/icon.svg` for the desktop app;
- a module script written inline in `ui/index.html` or `ui/menubar.html`,
  built like a module script with a `src`.

List what the page imports in `package.json` `dependencies`: `react` and
`react-dom` at least.

```json
{
  "dependencies": {
    "apps": "2.0.0-next.4",
    "effect": "4.1.6",
    "react": "19.2.0",
    "react-dom": "19.2.0"
  }
}
```

**What Executor ships for a page.** React and react-dom 19.2.0, Effect 4.1.6,
`@effect/atom-react` 4.1.6, `apps/page` and Tailwind 4.3.3 ship with Executor,
so a page using them builds without installing them. Declare those versions, or
leave a package undeclared, to use the shipped copy. A different version, and
any other package the page imports, is installed at deploy. Either way the page
is bundled the same way and comes out the same.

**What a page may import.** Executor builds a page against one prebuilt page
surface that holds these, so the build reads only the page's own files. A
page that imports anything else from these packages is built against the
shipped packages instead on local and self-hosted Executor, and is refused by
name on Executor Cloud, which builds only against the surface:

- `effect`: `absurd`, `flow`, `identity`, `pipe`, `Array`, `BigDecimal`, `BigInt`, `Boolean`, `Brand`, `Cause`, `Chunk`, `Clock`, `Config`, `Console`, `Context`, `Data`, `DateTime`, `Duration`, `Effect`, `Equal`, `Equivalence`, `Exit`, `Fiber`, `Filter`, `Function`, `Hash`, `HashMap`, `HashSet`, `Iterable`, `Layer`, `Match`, `Number`, `Option`, `Order`, `Predicate`, `Queue`, `Random`, `Record`, `Redacted`, `Ref`, `Result`, `Schedule`, `Schema`, `Scope`, `Stream`, `String`, `Struct`, `SubscriptionRef`, `Tuple`
- `effect/encoding`: `Base64`, `Base64Url`, `Hex`
- `effect/http`: `Cookies`, `FetchHttpClient`, `Headers`, `HttpBody`, `HttpClient`, `HttpClientError`, `HttpClientRequest`, `HttpClientResponse`, `HttpMethod`, `Url`, `UrlParams`
- `effect/http-api`: `HttpApi`, `HttpApiClient`, `HttpApiEndpoint`, `HttpApiError`, `HttpApiGroup`, `HttpApiMiddleware`, `HttpApiSchema`, `HttpApiSecurity`
- `effect/reactivity`: `AsyncResult`, `Atom`, `AtomHttpApi`, `AtomRef`, `AtomRegistry`, `AtomRpc`, `Hydration`, `Reactivity`
- `effect/sql`: `SqlClient`
- `@effect/atom-react`: `HydrationBoundary`, `RegistryContext`, `RegistryProvider`, `make`, `scheduleTask`, `useAtom`, `useAtomInitialValues`, `useAtomMount`, `useAtomRef`, `useAtomRefProp`, `useAtomRefPropValue`, `useAtomRefresh`, `useAtomSet`, `useAtomSubscribe`, `useAtomSuspense`, `useAtomValue`
- `apps/page`: `Accounts`, `Changes`, `NotSignedIn`, `PageOrigin`, `PageRequestFailed`, `Session`, `client`, `dataKey`, `pageHttpClient`, `session`, `withDataKey`
- `apps/providers/google`: `Gmail`
- `react`: the default export, `Activity`, `Children`, `Component`, `Fragment`, `Profiler`, `PureComponent`, `StrictMode`, `Suspense`, `cache`, `cacheSignal`, `cloneElement`, `createContext`, `createElement`, `createRef`, `forwardRef`, `isValidElement`, `lazy`, `memo`, `startTransition`, `unstable_useCacheRefresh`, `use`, `useActionState`, `useCallback`, `useContext`, `useDebugValue`, `useDeferredValue`, `useEffect`, `useEffectEvent`, `useId`, `useImperativeHandle`, `useInsertionEffect`, `useLayoutEffect`, `useMemo`, `useOptimistic`, `useReducer`, `useRef`, `useState`, `useSyncExternalStore`, `useTransition`, `version`
- `react/jsx-runtime`: `Fragment`, `jsx`, `jsxs`
- `react-dom/client`: `createRoot`, `hydrateRoot`, `version`

On Executor Cloud that holds however the page reaches these packages: a
stylesheet of theirs other than `apps/theme.css`, and an import whose path
resolves to one of their files, such as a relative path into `node_modules/`,
are refused by name too. An `import()` of a computed value is not bundled: the
browser fetches it as a URL when it runs, so it never reaches a package.

For the page to typecheck with `tsc --noEmit` (SKILL.md), the app's
`tsconfig.json` also needs `"jsx": "react-jsx"` and
`"lib": ["ES2023", "DOM", "DOM.Iterable"]`, and must include `ui/src`, as the
template's does.

**Before deploying.** Executor's own build runs at deploy, so run `tsc --noEmit`
first: it catches the page's type errors. A page that fails to build refuses
the whole deploy with `The page (ui/): ` and the bundler's message, which names
the file. The app's active version keeps running, so fix it and deploy again.

What the built-in build does not do, because no build code of the app's runs:
no Vite plugins of any kind (MDX, SVG as a component, a PWA plugin, Vue,
Svelte or Solid), no PostCSS config, Sass or Less, no `import.meta.env`, no `?raw` or `?url` imports, and no dev server.

**Vite, when the page needs it.** A page with a `ui/vite.config.ts` is built
with the app's own Vite instead, so plugins and the dev server work. That costs
the MCP path: local Executor builds such a page in a sandbox, but Executor Cloud
and the released self-host image do not, and answer `PageNotBuilt` unless the
page arrives built. On Linux the sandbox needs Linux 6.7 or later (Landlock ABI
4), which it uses to keep a build's network to the package registry; on an older
kernel it builds no page, the deploy answers `PageNotBuilt`, and Executor's log
says why. So a Vite page is deployed from a shell: the `executor` CLI
builds it on the author's machine and uploads `ui/dist/`. List Vite in
`devDependencies` and install the app's packages first (SKILL.md); without
Vite in `node_modules` the CLI answers `PageNotBuilt` with
`{"reason":"dependencies"}` and uploads nothing.

**A page sent already built.** Files under `ui/dist/` are served as they are,
and nothing is built: an `index.html` and the files it loads. Send an image or
any other binary file as
`{ "path": "ui/dist/logo.png", "encoding": "base64", "content": "<base64>" }`.

A deploy can carry a `PageBuildWarning` in its `warnings`. The page is
deployed, but the warning names something to fix or know: a `ui/menubar.html`
a Vite build left out, on a Mac whose sandbox cannot find processes a
build leaves behind, that such a process is not stopped when the build ends,
or, on a Linux kernel older than 6.12, that the build can signal your other
processes. On Linux 6.12 or later a build can signal only its own processes.

The page talks only to the app's own routes. Define them once with Effect's
`HttpApi`, implement the API on the server with `HttpApiBuilder`, and call it
from the page with `client(Api)` from `apps/page`: both sides are typed from
the same definition. Queries made through that client refresh by themselves
when the app writes to its own tables; for changes the database cannot see,
call `Changes.notify` on the server:

The API, in a file both sides import:

<!-- sample: samples/page-api.ts#page-api -->

```ts
// api.ts: the app's HTTP API, defined once. The server implements it with HttpApiBuilder; the
// page calls it through client(Api), so both sides are typed from this file.
import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";

export const Task = Schema.Struct({ id: Schema.Number, title: Schema.String });

export class TasksGroup extends HttpApiGroup.make("tasks").add(
  HttpApiEndpoint.get("list", "/api/tasks", { success: Schema.Array(Task) }),
  HttpApiEndpoint.post("add", "/api/tasks", {
    payload: Schema.Struct({ title: Schema.String }),
    success: Task,
  }),
) {}

export class Api extends HttpApi.make("tasks").add(TasksGroup) {}
```

<!-- /sample -->

And the page, which lists what the query returns, says so if it fails, and
adds through a mutation. The list refreshes by itself after the mutation, and
whenever the app writes to its own tables:

<!-- sample: samples/page.tsx#page-client -->

```tsx
// ui/src/main.tsx: a query, its result as it loads, and a mutation that refreshes it.
import "apps/theme.css";
import { RegistryProvider, useAtomSet, useAtomValue } from "@effect/atom-react";
import { client } from "apps/page";
import { AsyncResult } from "effect/reactivity";
import { createRoot } from "react-dom/client";
import { Api } from "./page-api.ts";

const tasks = client(Api);
const list = tasks.query("tasks", "list", {});
const add = tasks.mutation("tasks", "add");

function Tasks() {
  const current = useAtomValue(list);
  const save = useAtomSet(add);
  return (
    <main>
      <button type="button" onClick={() => save({ payload: { title: "Write the page" } })}>
        Add a task
      </button>
      {AsyncResult.isFailure(current) && <p role="alert">The tasks could not be loaded.</p>}
      {AsyncResult.isSuccess(current) && (
        <ul>
          {current.value.map((task) => (
            <li key={task.id}>{task.title}</li>
          ))}
        </ul>
      )}
    </main>
  );
}

const root = document.getElementById("root");
if (root !== null)
  createRoot(root).render(
    <RegistryProvider>
      <Tasks />
    </RegistryProvider>,
  );
```

<!-- /sample -->

<!-- sample: samples/changes.ts#changes -->

```ts
import { Changes } from "apps";
import { Effect } from "effect";

// A write to the app's own tables refreshes open pages by itself. A change the database
// cannot see (mail archived elsewhere, say) is announced:
export const afterArchive = Effect.gen(function* () {
  yield* Effect.log("archived in Gmail");
  yield* Changes.notify;
});
```

<!-- /sample -->

## An endpoint's errors: an array, not one union

Give an endpoint its errors as an array, `error: [A, B]`. Each member then
answers with its own status. One `Schema.Union([A, B])` as the error answers
every member with 500, keeping the member's body: a page that should see 401,
to send the person to link an account, sees 500 instead. Effect gives the
status per declared error, and a union as a whole has none. Executor cannot
see an endpoint's errors at deploy, so nothing warns about this.

<!-- sample: samples/http-errors.ts#http-errors -->

```ts
// Each error as its own member of an array: each keeps its own status (401, 503).
const Inbox = HttpApiEndpoint.get("inbox", "/api/inbox", {
  success: Schema.Array(Schema.String),
  error: [HttpApiError.Unauthorized, HttpApiError.ServiceUnavailable],
});

// Not this: one Schema.Union as the error. Effect answers every member of it with 500, keeping
// the member's body, because the union as a whole has no one status.
const InboxWrong = HttpApiEndpoint.get("inboxWrong", "/api/inbox-wrong", {
  success: Schema.Array(Schema.String),
  error: Schema.Union([HttpApiError.Unauthorized, HttpApiError.ServiceUnavailable]),
});
```

<!-- /sample -->

## Pushing to the page: stream, not a WebSocket

An app cannot accept a WebSocket at its own address, on any Executor: the
forwarder in front of the app drops the `Upgrade` header, so the app's route
sees a plain request. To push updates to the page, stream them: answer a `GET`
with server-sent events, and read them in the page with `EventSource`. The
stream begins at once, so it is within the 60-second first response, and a
deploy that cuts it is followed by the browser's own reconnect.

The app can open a WebSocket to another service: the global `WebSocket` and
Effect's `Socket.makeWebSocket` both work, and a route's streamed answer can
hold one open for as long as that request lasts (120 s measured on
self-host, 2026-11-27).

<!-- sample: samples/push.ts#push -->

```ts
import { Effect, Schedule, Stream } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

const encoder = new TextEncoder();

// Server-sent events over a plain GET: the page reads them with `new EventSource("/api/events")`,
// which reconnects by itself when a deploy cuts the stream.
export const Events = HttpRouter.add(
  "GET",
  "/api/events",
  Effect.succeed(
    HttpServerResponse.stream(
      Stream.fromSchedule(Schedule.spaced("5 seconds")).pipe(
        Stream.map((tick) => encoder.encode(`data: ${JSON.stringify({ tick })}\n\n`)),
      ),
      { contentType: "text/event-stream", headers: { "cache-control": "no-cache" } },
    ),
  ),
);
```

<!-- /sample -->

Nothing an app answers at its own address is cacheable. Executor sends
`cache-control: no-store` on every answer from an app's routes, public paths
included, whatever the app sets. Only the page's built files and the app's
icon keep Executor's own caching. That's because an app's address serves its
signed-in members on a shared origin. A route's own `cache-control` (the
`no-cache` above) is replaced.

`apps/page` also gives the page `Session` (the same caller the server sees)
and `Accounts.link(name)` (send the person to link an account and back).
`apps/desktop` is for the page running inside Executor's desktop app.

To match Executor's look, import `apps/theme.css`.

**Checking a page from a terminal:** the page needs a signed-in browser, so
`curl` gets 401 (`UiUnauthorized`) with or without an API key. Check the app's
logic through its tools, or give the person the address to open. Don't make the
page public just to check it: public is for a page anyone may see
(identity.md).

## A preview on the app's listing

An app with a page may add `preview.ts` at its root. When the app is
published, its listing shows a live demo: the app's own server and page,
running in the visitor's browser over SQLite in WASM, with no Executor and no
network. Nothing the visitor does reaches the app's real data.

<!-- sample: samples/preview.ts#preview -->

```ts
import * as Preview from "apps/preview";
import { Clock, Effect } from "effect";
import { SqlClient } from "effect/sql";

export default Preview.define({
  session: { id: "maya", name: "Maya Chen", email: "maya@example.com" },
  settings: { GREETING: "Welcome" },
  tokens: { "github:maya": "demo-token" },
  http: Preview.respond((request) =>
    request.url === "https://api.github.com/user" ? Response.json({ login: "maya" }) : undefined,
  ),
  seed: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const now = yield* Clock.currentTimeMillis;
    yield* sql`INSERT INTO items (user_id, title, created_at) VALUES (${"maya"}, ${"Plan the launch"}, ${now})`;
  }),
});
```

<!-- /sample -->

`seed` is an Effect run once the migrations ran and before the app starts,
with the app's `SqlClient`, `KeyValueStore`, `HttpClient` and settings as
`Config`. `session` is who the page is signed in as; `settings` and `tokens`
work as in `apps/testing` (testing.md). The app's outbound requests, and every
linked account's `http`, reach only `http`: `Preview.respond` answers from a
function, and a request it doesn't answer fails with an `HttpClientError`, as
offline. `now` sets where the clock starts. The visitor's "Reset demo" button
starts again from the seed.

The deploy builds the preview beside the page. A preview that can't be built,
say because the server imports a Node built-in, is a deploy warning, never a
failed deploy. Publishing a version attaches the preview a deploy of that
code built; nothing is run to make one.
