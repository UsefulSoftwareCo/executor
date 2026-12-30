# MCP session store

Effect 4.2.1's Streamable HTTP server keeps each stateful session (the
`initialize` it negotiated and the client's log level) in the server's memory
only. Cloud serves MCP sessions from Durable Objects, which Cloudflare evicts
after about 70–140 s without a request and restarts on every deploy. The
client's next request then gets `404`, and it must initialize again, which costs
it about 3 s.

`effect@4.2.1.patch` adds a `sessions` option to `McpServer.layerHttp`, a
`SessionStore` with `save` and `load`. It changes `ai/McpServer` and
`ai/internal/mcpRuntime` / `mcpStatefulRuntime` in source and in the distributed
JavaScript and types:

- `initialize` saves the new session before its response carries the id:
  its negotiated `initialize` payload, encoded, as `StoredSession`.
- `logging/setLevel` saves the session again with the level.
- Before admitting a POST, the server loads a session id it does not hold. The
  store passes the stored value to the server's `restore`, which decodes it and
  registers it under the same id, with the protocol adapter of the stored version,
  and returns whether it did. A value it cannot decode, or a version this server no
  longer serves, returns `false` and leaves the id unknown, and the request gets
  `404` as before. The store runs `restore` between its read and its write, so it
  can refresh only a session the server accepted.
- Nothing else writes or reads the store. A request for a session in memory
  never touches it, so a warm request costs nothing more.
- A store holds protocol state only. The host authenticates every request and decides who may use a session.

Effect 4.2 bounds HTTP sessions itself with `maxSessions` (default `10_000`): past it,
`initialize` forgets the least recently used session without a request in flight, and
when every session has one it opens the new session past the bound. A request's hold
on its session lasts until its response stream ends. The patch adds two options on top:

- `heldSession`: the application holds work only this session can reach, such as a
  paused program a browser client resumes through it. A held session is never the one
  forgotten. Executor passes it in browser mode.
- `sessionOverflow: "refuse"`: the bound is a hard one. Admitting an `initialize`
  takes its session's place in the same synchronous step as the check, so sessions
  opened together never pass the bound; a request that ends before its session opens
  gives the place back through the request's scope. When every session owns work,
  `initialize` is refused with `503`, `Retry-After: 1` and the `-32013`
  resource-exhausted error. A stored session restored with no place free stays unknown
  (`404`).

Executor sets `sessionOverflow: "refuse"` whenever it sets `maxSessions` (self-host,
256 per client), and `maxSessions: "unbounded"` otherwise, which is what 4.1.4 did
without a bound: every session stays for the server's life, since the transport
implements no session DELETE. A store, when present, can still restore a forgotten
session.

A stored value is the encoded `initialize` payload and the log level, the same shape
4.1.4 wrote, so sessions Cloud stored before the upgrade restore after it
(`apps/hosted/cloud/test/mcp-session-store.test.ts`).

Without `sessions` nothing changes. The store is not consulted for stateless
2026-07-28 requests, which have no session. Resource subscriptions are kept only
for connection transports, and `layerHttp` has no GET stream or event
resumption, so a stored session needs nothing else.

The change is the `McpServer: keep HTTP sessions in a store, hold them for the host,
refuse past a hard bound` commit of the local Effect branch the patch is built from.
Remove it when an Effect release keeps sessions in a store and holds them for the
application.
