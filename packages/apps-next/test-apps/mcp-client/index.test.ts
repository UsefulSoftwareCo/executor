import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { Mcp, McpServer } from "apps";
import * as Testing from "apps/testing";
import { Effect, Layer, Predicate } from "effect";
import { McpClient, McpProtocol } from "effect/ai";
import { ChildProcess } from "effect/process";
import { fileURLToPath } from "node:url";

const server = McpServer.layerHttpRequestScoped({
  name: "mcp-client",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
});

const client = McpClient.layerStdio({
  name: "local",
  version: "1.0.0",
  command: ChildProcess.make(process.execPath, [
    fileURLToPath(new URL("echo.mjs", import.meta.url)),
  ]),
  protocol: McpProtocol.v2025_11_25,
});
const app = (layer = client) =>
  Mcp.proxy({
    prefix: "local",
    client: layer,
    operations: { block: ["blocked"] },
    provided: { user: Effect.succeed("from-app") },
    approval: ({ tool, input }) =>
      tool === "echo" && !Predicate.hasProperty(input, "user") ? "ask" : "allow",
  }).pipe(Layer.provide(server), Layer.provide(NodeServices.layer));

const caller = { as: "u1" };

it.effect("lists a stdio tool with its schemas and only the upstream's own metadata", () =>
  Effect.gen(function* () {
    const test = yield* Testing.make(app(), { print: "none" });
    expect(yield* test.listTools(caller)).toEqual([
      {
        name: "local.echo",
        description: "Repeat",
        inputSchema: {
          type: "object",
          properties: { text: { type: "string" } },
          required: ["text"],
        },
        outputSchema: { type: "object", properties: { echo: { type: "string" } } },
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        meta: {
          "example.org/label": "echo",
          "io.executor/approval": "per-call",
          "io.executor/revision": expect.stringMatching(/^[a-f0-9]{64}$/u),
        },
      },
    ]);
    expect(yield* test.approval("local.echo", { user: "spoof" }, caller)).toBe("ask");
  }).pipe(Effect.scoped),
);

it.effect("calls without a previous listing and keeps structured content and tool failures", () =>
  Effect.gen(function* () {
    const test = yield* Testing.make(app(), { print: "none" });
    const called = yield* test.callTool("local.echo", { text: "hello", user: "spoof" }, caller);
    expect(called).toMatchObject({
      text: "stdio:hello",
      structured: { echo: "from-app:hello" },
      isError: false,
      errors: [],
    });
    const failed = yield* test.callTool("local.echo", { text: "fail" }, caller);
    expect(failed).toMatchObject({
      text: "stdio:fail",
      structured: { echo: "from-app:fail" },
      isError: true,
    });
  }).pipe(Effect.scoped),
);

it.effect("closes each client after the operation, including a JSON-RPC error", () =>
  Effect.gen(function* () {
    let closed = 0;
    const scoped = client.pipe(
      Layer.tap(() =>
        Effect.addFinalizer(() =>
          Effect.sync(() => {
            closed++;
          }),
        ),
      ),
    );
    const test = yield* Testing.make(app(scoped), { print: "none" });
    yield* test.listTools(caller);
    expect(closed).toBe(1);
    const failed = yield* test.callTool("local.echo", {}, caller);
    expect(failed).toMatchObject({
      isError: true,
      text: "Invalid echo (code -32602)",
      errors: [],
    });
    expect(closed).toBe(2);
    expect(
      (yield* Effect.exit(test.callTool("local.blocked", { text: "blocked" }, caller)))._tag,
    ).toBe("Failure");
    expect(closed).toBe(2);
  }).pipe(Effect.scoped),
);
