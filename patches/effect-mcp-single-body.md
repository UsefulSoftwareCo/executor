# MCP request bodies held once

Effect 4.2.1's Streamable HTTP server reads and parses each POST twice: once to
admit it, once to decode it for the RPC server. Both generators keep what they
read until the request ends. A tool call can run for minutes, so its session held
the body's bytes, its text and two parsed messages all that time. Cloud runs
sessions in Durable Objects that share a 128 MB isolate, so a few calls with inputs
of several megabytes reset it and lost every connection on it.

`effect@4.2.1.patch` changes `ai/McpServer` and `rpc/RpcServer`, in source and in
the distributed JavaScript and types:

- Admission hands the text it read to the RPC server, so `request.text` is read
  once per POST, and drops its own parsed message once the request is admitted.
- `RpcServer.makeProtocolWithHttpEffect` takes `readText`, which reads a request's
  text in place of `request.text`, and drops the text once it is decoded.

What a client receives does not change. `makeMcp` in
`packages/mcp/src/implementation/server.ts` relies on the single read: it gives the
server a request whose text can be read only once.

`packages/mcp/test/call-input-memory.test.ts` measures what a running call holds.
Remove the change when an Effect release keeps one copy of a request.
