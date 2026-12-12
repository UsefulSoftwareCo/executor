# MCP request spans

Since Effect 4.1, `McpServer` opens a server span for each request. Effect 4.2 names
it after the JSON-RPC method with the tool or prompt appended when one by that name
is registered, such as `tools/call get_weather`, and records it as `gen_ai.tool.name`
or `gen_ai.prompt.name`, and a registered static resource's URI as
`mcp.resource.uri`. It does so when the span starts: before the server knows whether
the caller may see that registration. Cloud registers each app's tools on the shared
server (`packages/mcp/src/implementation/native-apps.ts`) and hides the ones a
caller may not use with a visibility, so a call to a hidden app's tool put that app's
tool name, and with it the app it belongs to, into the span of a caller who may not
know it exists.

`effect@4.2.1.patch` changes `requestSpanOptions` in `ai/McpServer`, in source and
distributed JavaScript, as `effect@4.1.4.patch` did:

- The span is named after the method alone: `tools/call`, `tools/list`,
  `initialize`.
- It records no name, URI or argument from the request. `Toolkit.handle` records
  `gen_ai.tool.name` once a call reaches a tool the caller may use, so a call to
  `execute`, `resume` or `skills` names its tool, and a call to an unknown or hidden
  tool names none.

The span keeps `mcp.method.name`, `mcp.protocol.version`, `jsonrpc.request.id`,
`mcp.session.id`, `network.transport` and, for `tools/call`,
`gen_ai.operation.name`. Tool arguments are recorded only by `Toolkit.handle` and
only when `Toolkit.RecordToolArguments` is set, which Executor never sets.

A request the caller got wrong (parse error, invalid request, method not found,
invalid params, resource not found) does not fail its span. The span records the
JSON-RPC code as `rpc.status_code`, such as `-32602` for an unknown tool. Other
failures record the code as `error.type` too and fail the span.

The change is the `McpServer: name request spans after the method alone` commit of
the local Effect branch the patch is built from, with a test that a tool or resource
a visibility hides never reaches the span. Remove it when an Effect release records a
requested name only after the caller's visibility admits it, or makes that
configurable.
