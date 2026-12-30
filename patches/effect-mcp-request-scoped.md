# Request-scoped tool lists, instructions and descriptions in the Effect MCP server

Executor's per-caller Tools surface (Optimized, Per-app and All tools) shows each
caller its own router or direct tools, its own instructions, and `search` and
`call` descriptions that name its connected apps. Effect 4.2.1 has
`McpServer.toolSource({ list, call, owns })` for tools known per request, but a
source cannot page its tools across `tools/list` cursors, `instructions` is one
static string, and a registered tool's descriptor is fixed at registration. The
surface therefore rewrote request bodies (calls went to a hidden tool, cursors
were stripped) and response bodies (tool pages, instructions and descriptions
were spliced in).

`effect@4.2.1.patch` adds three hooks, in source, distributed JavaScript and
`McpServer.d.ts`:

- **Paged tool sources.** `McpServer.toolSource({ listPage, listFirst, call, owns })`:
  `listPage(cursor)` receives each `tools/list` cursor unchanged and returns its
  page and `nextCursor`. A request without a cursor lists the registered tools,
  unpaged sources and the paged source's first page (`listFirst: true` puts it
  first); a request with a cursor lists that source's page only. A server has
  at most one paged source; without one, a cursor fails with `InvalidParams` as
  before. Sourced tools are projected per protocol revision like registered
  tools.
- **`requestInstructions`** on `McpServer.layerHttp` (and the other layers): an
  Effect run in each `initialize` and 2026-07-28 `server/discover` with
  `McpRequestContext` and the request's services. `undefined` sends the static
  `instructions`.
- **`describe`** on `McpServer.toolkit`, `registerToolkit` and `addTool`: maps a
  registered tool's descriptor on each `tools/list` that lists it, after
  visibility checks. Calls still use the registered descriptor and handler.

The patch also keeps a tool's root input-schema keywords for 2024-11-05 and
2025-03-26 clients. Effect 4.2.1 listed only `type`, `properties`, `required` and
`$defs` at the root for them, so moving the surface's tools onto effect's
projection would have dropped keywords such as `additionalProperties` and
`oneOf` that the hand projection kept. Both dated schemas allow them.

`packages/mcp` registers one paged source for routers and direct tools,
computed per request, whose `call` checks the grant and layout again on every
call; computes instructions with `requestInstructions`; and indexes the
connected apps into `search` and `call` with `describe`. `tool-surface.test.ts`
covers the result.

The hooks and the schema fix are four commits on Effect 4.2.1, on the local branch
`executor/effect-4-2-1-surface-hooks` after the commits the other `effect-mcp-*`
notes describe. Remove them when an Effect release ships paged tool sources,
per-request instructions and per-request tool descriptions, and the schema fix when an Effect release keeps root keywords for dated clients.
