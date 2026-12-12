/**
 * What `RemoteMcp.proxy` carries from a remote MCP server to the app's own MCP server, over each
 * transport a remote may speak: tools and their pages, `operations` and `approval`, resources and
 * templates, prompts and completions, the HTTP+SSE fallback and its memory, redirects, failures,
 * cancellation, and a 2025-11-25 server that asks mid-call. See `docs/remote-proxy-parity.md`.
 */
import { expect, it } from "@effect/vitest";
import { McpServer, RemoteMcp } from "apps";
import * as Testing from "apps/testing";
import { Effect, Fiber, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import {
  archive,
  confirm,
  echo,
  failing,
  numbered,
  stalled,
  type Transport,
  upstream,
  type UpstreamOptions,
} from "./upstream.ts";

const server = McpServer.layerHttpRequestScoped({
  name: "remote-parity",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
});

const proxied = (options: Partial<Parameters<typeof RemoteMcp.proxy>[0]> = {}) =>
  RemoteMcp.proxy({
    url: "https://remote.example.test/mcp",
    prefix: "notes",
    description: "A notes server.",
    ...options,
  }).pipe(Layer.provide(server));

const started = (
  options: UpstreamOptions,
  part: Partial<Parameters<typeof RemoteMcp.proxy>[0]> = {},
) =>
  Effect.gen(function* () {
    const remote = upstream(options);
    const test = yield* Testing.make(proxied(part), { http: remote.http, print: "none" });
    return { remote, test };
  });

interface Reply {
  readonly result?: Record<string, unknown>;
  readonly error?: { readonly code: number; readonly message: string };
}

/** One JSON-RPC request to the app's MCP server, as Executor sends it, answered whole. */
const rpc = (
  test: Testing.TestApp,
  method: string,
  params: Record<string, unknown> = {},
  name?: string,
) =>
  Effect.gen(function* () {
    const response = yield* test.fetch(
      new Request("http://app.test/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": method,
          ...(name === undefined ? {} : { "mcp-name": name }),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method,
          params: {
            ...params,
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {},
            },
          },
        }),
      }),
      { as: "u1" },
    );
    return (yield* Effect.promise(() => response.json())) as Reply;
  });

const transports: ReadonlyArray<Transport> = ["2026-07-28", "2025-11-25", "sse"];

for (const transport of transports) {
  it.effect(`${transport}: tools are listed under the prefix, every page of them, and called`, () =>
    Effect.gen(function* () {
      const { test } = yield* started({
        transport,
        tools: [echo, ...numbered(5)],
        pageSize: 2,
      });
      const names = (yield* test.listTools({ as: "u1" })).map((tool) => tool.name);
      expect(names).toEqual([
        "notes.echo",
        "notes.tool_1",
        "notes.tool_2",
        "notes.tool_3",
        "notes.tool_4",
        "notes.tool_5",
      ]);
      const called = yield* test.callTool("notes.echo", { text: "hi" }, { as: "u1" });
      expect(called).toMatchObject({ isError: false, text: "hi" });
    }).pipe(Effect.scoped),
  );

  it.effect(
    `${transport}: resources, templates and a read under a template reach the caller with their URIs unchanged`,
    () =>
      Effect.gen(function* () {
        const { test } = yield* started({ transport });
        const listed = yield* rpc(test, "resources/list");
        expect(listed.result?.["resources"]).toEqual([
          { uri: "notes://readme", name: "Readme", mimeType: "text/markdown" },
          { uri: "notes://changelog", name: "Changelog", mimeType: "text/markdown" },
        ]);
        const templates = yield* rpc(test, "resources/templates/list");
        expect(templates.result?.["resourceTemplates"]).toEqual([
          { uriTemplate: "notes://pages/{page}", name: "A page", mimeType: "text/plain" },
        ]);
        const read = yield* rpc(
          test,
          "resources/read",
          { uri: "notes://pages/7" },
          "notes://pages/7",
        );
        expect(read.result?.["contents"]).toEqual([
          { uri: "notes://pages/7", mimeType: "text/plain", text: "contents of notes://pages/7" },
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    `${transport}: prompts are listed under the prefix, built and their arguments completed`,
    () =>
      Effect.gen(function* () {
        const { test } = yield* started({ transport });
        const listed = yield* rpc(test, "prompts/list");
        expect(listed.result?.["prompts"]).toEqual([
          {
            name: "notes.summarise",
            description: "Summarise a note",
            arguments: [{ name: "note", required: true }],
          },
        ]);
        const built = yield* rpc(
          test,
          "prompts/get",
          { name: "notes.summarise", arguments: { note: "readme" } },
          "notes.summarise",
        );
        expect(built.result?.["messages"]).toEqual([
          { role: "user", content: { type: "text", text: "Summarise readme" } },
        ]);
        const completed = yield* rpc(test, "completion/complete", {
          ref: { type: "ref/prompt", name: "notes.summarise" },
          argument: { name: "note", value: "r" },
        });
        expect(completed.result?.["completion"]).toEqual({
          values: ["readme", "roadmap"],
          total: 2,
          hasMore: false,
        });
      }).pipe(Effect.scoped),
  );

  it.effect(
    `${transport}: a failed tool result reaches the caller as an error result, with the remote's text`,
    () =>
      Effect.gen(function* () {
        const { test } = yield* started({ transport, tools: [failing] });
        const called = yield* test.callTool("notes.failing", {}, { as: "u1" });
        expect(called).toMatchObject({ isError: true, text: "the record is locked" });
      }).pipe(Effect.scoped),
  );
}

it.effect("2026-07-28: a URI that is not plain ASCII reaches the remote's Mcp-Name encoded", () =>
  Effect.gen(function* () {
    const { test } = yield* started({ transport: "2026-07-28" });
    const uri = "notes://pages/日本語";
    const read = yield* rpc(
      test,
      "resources/read",
      { uri },
      `=?base64?${Buffer.from(uri, "utf8").toString("base64")}?=`,
    );
    expect(read.result?.["contents"]).toEqual([
      { uri, mimeType: "text/plain", text: `contents of ${uri}` },
    ]);
  }).pipe(Effect.scoped),
);

it.effect(
  "2025-11-25: prompts, templates and resources share one session with the caller's calls, opened once",
  () =>
    Effect.gen(function* () {
      const { remote, test } = yield* started({ transport: "2025-11-25" });
      yield* test.listTools({ as: "u1" });
      remote.received.length = 0;
      yield* rpc(test, "prompts/list");
      yield* rpc(
        test,
        "prompts/get",
        { name: "notes.summarise", arguments: { note: "readme" } },
        "notes.summarise",
      );
      yield* rpc(test, "resources/list");
      yield* rpc(test, "resources/templates/list");
      yield* rpc(test, "resources/read", { uri: "notes://readme" }, "notes://readme");
      yield* test.callTool("notes.echo", { text: "hi" }, { as: "u1" });
      expect(
        remote.received.map((request) => request.rpc),
        "one handshake for every request, then the requests themselves",
      ).toEqual([
        "initialize",
        "notifications/initialized",
        "prompts/list",
        "prompts/get",
        "resources/list",
        "resources/templates/list",
        "resources/read",
        "tools/call",
      ]);
    }).pipe(Effect.scoped),
);

it.effect(
  "a remote that serves only the HTTP+SSE transport is found after both Streamable HTTP handshakes fail with 405, and remembered",
  () =>
    Effect.gen(function* () {
      const { remote, test } = yield* started({ transport: "sse" });
      yield* test.listTools({ as: "u1" });
      const first = remote.received.map((request) => `${request.method} ${request.path}`);
      expect(first.slice(0, 3)).toEqual(["POST /mcp", "POST /mcp", "GET /mcp"]);
      remote.received.length = 0;
      yield* test.callTool("notes.echo", { text: "again" }, { as: "u1" });
      expect(remote.received.map((request) => `${request.method} ${request.rpc ?? ""}`)).toEqual([
        "GET ",
        "POST initialize",
        "POST notifications/initialized",
        "POST tools/call",
      ]);
      expect(remote.streams.every((stream) => stream.state.cancelled || stream.state.closed)).toBe(
        true,
      );
    }).pipe(Effect.scoped),
);

it.effect(
  "an HTTP+SSE remote's instructions reach the app's own, under the part's heading, as a Streamable HTTP remote's do",
  () =>
    Effect.gen(function* () {
      const { test } = yield* started({
        transport: "sse",
        instructions: "Search notes before writing one.",
      });
      yield* test.listTools({ as: "u1" });
      const discovered = yield* rpc(test, "server/discover");
      expect(String(discovered.result?.["instructions"])).toContain(
        "## notes: A notes server.\n\nSearch notes before writing one.",
      );
    }).pipe(Effect.scoped),
);

it.effect(
  "an HTTP+SSE remote that names a message address on another origin is never posted to, and its listing fails",
  () =>
    Effect.gen(function* () {
      const { remote, test } = yield* started({
        transport: "sse",
        endpoint: "https://elsewhere.example.test/messages?sessionId=1",
      });
      const listed = yield* rpc(test, "tools/list");
      expect(listed.error?.message).toContain(
        'The remote MCP server under "notes" did not list its tools',
      );
      expect(remote.received.map((request) => `${request.method} ${request.path}`)).toEqual([
        "POST /mcp",
        "POST /mcp",
        "GET /mcp",
      ]);
    }).pipe(Effect.scoped),
);

for (const transport of ["2025-11-25", "sse"] as const)
  it.effect(
    `${transport}: a remote that asks elicitation/create mid-call is told at once that it cannot be answered, and the caller is told why`,
    () =>
      Effect.gen(function* () {
        const { remote, test } = yield* started({ transport, tools: [confirm] });
        const called = yield* test.callTool("notes.confirm", {}, { as: "u1" });
        expect(called.isError).toBe(true);
        expect(called.text).toBe(
          'The remote MCP server under "notes" asked for elicitation/create in the middle of the call. Executor cannot pass that on from a server that speaks MCP 2025-11-25 or the HTTP+SSE transport (it can from one that speaks 2026-07-28, which asks with input_required), so the server was told it cannot be answered',
        );
        expect(remote.received.some((request) => request.rpc === "answer")).toBe(true);
        const warnings = (yield* test.logs).filter((line) => line.level === "Warn");
        expect(warnings.map((line) => line.message)).toContain(
          `RemoteMcp.proxy: ${called.text} (confirm)`,
        );
      }).pipe(Effect.scoped),
  );

it.effect(
  "operations.block hides a tool and refuses its call, and approval answers per tool before any call",
  () =>
    Effect.gen(function* () {
      const { remote, test } = yield* started(
        { transport: "2026-07-28", tools: [echo, archive, failing] },
        {
          operations: { block: ["failing"] },
          approval: ({ tool }) =>
            tool === "archive" ? "ask" : tool === "echo" ? "allow" : undefined,
        },
      );
      const names = (yield* test.listTools({ as: "u1" })).map((tool) => tool.name);
      expect(names).toEqual(["notes.echo", "notes.archive"]);
      remote.received.length = 0;
      expect(yield* test.approval("notes.archive", { id: "1" }, { as: "u1" })).toBe("ask");
      expect(yield* test.approval("notes.echo", { text: "x" }, { as: "u1" })).toBe("allow");
      expect(remote.received).toEqual([]);
      const blocked = yield* rpc(
        test,
        "tools/call",
        { name: "notes.failing", arguments: {} },
        "notes.failing",
      );
      expect(blocked.error?.message ?? "").toContain("notes.failing");
      expect(remote.received.filter((request) => request.rpc === "tools/call")).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect("a remote that moved within its own origin is followed there for lists and calls", () =>
  Effect.gen(function* () {
    const { remote, test } = yield* started({ transport: "2026-07-28", movedTo: "/v2/mcp" });
    expect((yield* test.listTools({ as: "u1" })).map((tool) => tool.name)).toEqual(["notes.echo"]);
    expect((yield* test.callTool("notes.echo", { text: "moved" }, { as: "u1" })).text).toBe(
      "moved",
    );
    expect(remote.received.some((request) => request.path === "/v2/mcp")).toBe(true);
  }).pipe(Effect.scoped),
);

it.effect(
  "a remote redirecting to another origin is not followed, and the listing fails as the part's",
  () =>
    Effect.gen(function* () {
      const { remote, test } = yield* started({
        transport: "2026-07-28",
        movedTo: "https://elsewhere.example.test/mcp",
      });
      const listed = yield* rpc(test, "tools/list");
      expect(listed.error?.message).toContain('The remote MCP server under "notes"');
      expect(remote.received.every((request) => !request.path.includes("elsewhere"))).toBe(true);
      expect((yield* test.logs).map((line) => line.message)).toContain(
        'RemoteMcp.proxy: the server under "notes" redirected to another origin, https://elsewhere.example.test, which is not followed',
      );
    }).pipe(Effect.scoped),
);

for (const [status, kind] of [
  [401, "unauthorized"],
  [429, "rate_limited"],
  [503, "unavailable"],
] as const)
  it.effect(
    `a remote answering ${status} fails the listing and a call with the kind ${kind}, and nothing it wrote`,
    () =>
      Effect.gen(function* () {
        const { test } = yield* started({ transport: "2026-07-28", refuse: { status } });
        const listed = yield* rpc(test, "tools/list");
        expect(listed.error?.message).toBe(
          `The remote MCP server under "notes" did not list its tools (${kind})`,
        );
        const called = yield* rpc(
          test,
          "tools/call",
          { name: "notes.echo", arguments: { text: "x" } },
          "notes.echo",
        );
        expect(called.result).toMatchObject({
          isError: true,
          content: [
            {
              type: "text",
              text: `The remote MCP server under "notes" did not run notes.echo (${kind})`,
            },
          ],
        });
      }).pipe(Effect.scoped),
  );

it.effect("a JSON-RPC error from the remote reaches the caller after the part's own text", () =>
  Effect.gen(function* () {
    const { test } = yield* started({ transport: "2026-07-28" });
    const read = yield* rpc(test, "resources/read", { uri: "notes://missing" }, "notes://missing");
    expect(read.error?.message).toBe(
      'The remote MCP server under "notes" did not read notes://missing (failed): Resource notes://missing not found (code -32002)',
    );
  }).pipe(Effect.scoped),
);

it.effect("sse: a call the caller gives up on ends the remote's session", () =>
  Effect.gen(function* () {
    const { remote, test } = yield* started({ transport: "sse", tools: [echo, stalled] });
    yield* test.listTools({ as: "u1" });
    const waiting = yield* Effect.forkChild(test.callTool("notes.stalled", {}, { as: "u1" }));
    yield* Effect.promise(() => remote.reached);
    yield* Fiber.interrupt(waiting);
    yield* Effect.promise(() => remote.ended());
    expect(remote.sessions.opened).toBe(3);
  }).pipe(Effect.scoped),
);

it.effect("2025-11-25: a call the caller gives up on is cancelled in the session kept open", () =>
  Effect.gen(function* () {
    const { remote, test } = yield* started({
      transport: "2025-11-25",
      tools: [echo, stalled],
    });
    yield* test.listTools({ as: "u1" });
    const waiting = yield* Effect.forkChild(test.callTool("notes.stalled", {}, { as: "u1" }));
    yield* Effect.promise(() => remote.reached);
    yield* Fiber.interrupt(waiting);
    yield* Effect.promise(() => remote.ended({ sessionsToo: false }));
    expect(remote.received.map((found) => found.rpc)).toContain("notifications/cancelled");
    expect(remote.sessions).toEqual({ opened: 2, closed: 1 });
  }).pipe(Effect.scoped),
);
