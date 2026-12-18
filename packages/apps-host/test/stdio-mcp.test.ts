import { expect } from "@effect/vitest";
import { tests, processProbe, stdioApp } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import declarations from "./stdio-mcp.verifies.ts";

const listing = Schema.Struct({
  result: Schema.Struct({
    tools: Schema.Array(
      Schema.Struct({
        annotations: Schema.Struct({ readOnlyHint: Schema.Boolean }),
        _meta: Schema.Struct({ "io.executor/revision": Schema.String }),
      }),
    ),
  }),
});

tests(declarations, {
  "local-only": () =>
    Effect.gen(function* () {
      const server = "packages/apps-next/test-apps/mcp-client/echo.mjs";
      const { request: local, makeWritable } = yield* stdioApp(server, true);
      const call = { name: "local.echo", arguments: { text: "hello", user: "Ada" } };
      const listed = yield* local("tools/list");
      expect(listed).toMatchObject({
        result: { tools: [{ name: "local.echo" }, { name: "local.blocked" }] },
      });
      const [echo] = Schema.decodeUnknownSync(listing)(listed).result.tools;
      expect(echo?.annotations.readOnlyHint).toBe(true);
      const revision = echo?._meta["io.executor/revision"];
      expect(revision).toMatch(/^[0-9a-f]{64}$/u);
      expect(yield* local("tools/call", call, revision)).toMatchObject({
        result: {
          content: [{ type: "text", text: "stdio:hello" }],
          structuredContent: { echo: "Ada:hello" },
        },
      });
      yield* makeWritable;
      expect(yield* local("tools/call", call, revision)).toMatchObject({
        result: {
          isError: true,
          content: [{ text: "The tool local.echo changed since it was listed" }],
        },
      });
      const [changed] = Schema.decodeUnknownSync(listing)(yield* local("tools/list")).result.tools;
      expect(changed?.annotations.readOnlyHint).toBe(false);
      expect(changed?._meta["io.executor/revision"]).not.toBe(revision);
      expect(yield* processProbe).toEqual({ output: "ready", code: 0 });
      const { request: restricted } = yield* stdioApp(server, false);
      expect(yield* restricted("tools/list")).toMatchObject({
        error: { code: -32603, message: "Cannot spawn MCP server" },
      });
      expect(yield* restricted("tools/call", call)).toMatchObject({
        result: { isError: true, content: [{ type: "text", text: "Cannot spawn MCP server" }] },
      });
    }).pipe(Effect.scoped),
});
