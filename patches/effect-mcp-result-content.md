# Tool result content in the Effect MCP server

Effect's `McpServer.registerToolkit` sends every successful tool result as
one text block holding the result's JSON, with the same value as
`structuredContent`. A tool cannot return other content blocks, so the images and
audio an app tool returns reached the MCP client as base64 inside that text: the
model never saw them, and the bytes counted against the client's text limits
twice ([public issue 2482](https://github.com/UsefulSoftwareCo/executor/issues/2482)).

`effect@4.2.1.patch` adds the `McpServer.ResultContent` tool annotation, in source,
distributed JavaScript and `McpServer.d.ts`. Its value builds a successful
result's `content` and `structuredContent` from the encoded value. The server
decodes what it returns as a `CallToolResult`, so content uses the MCP wire
encoding (image data is base64), and a block that does not decode is an internal
tool error. Declared failures, and tools without the annotation, keep the
default result.

The annotation also receives the negotiated protocol revision. Effect refuses a
whole result when its client's revision does not know one of its content blocks:
2025-03-26 has no `resource_link`, so a completed call answered with an
invalid-params error. `executionResultContent` leaves such data in the JSON for
that revision, as it was before the annotation moved it.

`packages/mcp` annotates `execute`, `call` and `resume` in every elicitation
mode with `executionResultContent`, which moves each MCP image or audio block out
of the result into its own content block. `mcp-direct-calls.spec.ts` checks the
blocks a client receives.

Effect 4.2 lets a tool shape its content two ways, and neither sends what this
annotation sends. A `registerToolkit` `content` mapper builds the blocks but drops the
tool's `outputSchema` and the result's `structuredContent`. A tool's `toModelOutput`
builds the blocks but keeps the encoded value, base64 included, as `structuredContent`,
so the bytes still count twice; it also has no embedded resource block. The
annotation takes precedence over both. Remove it when an Effect release lets a tool
return its own `structuredContent` beside its content blocks.
