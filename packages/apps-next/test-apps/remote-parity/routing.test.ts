import { expect, it } from "@effect/vitest";
import { Access, Accounts, Provider, RemoteMcp } from "apps";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { proxied, rpc, started } from "./proxy.ts";
import { archive, upstream } from "./upstream.ts";

it.effect(
  "2026-07-28: Mcp-Name carries the upstream tool and prompt names and a Base64-encoded Unicode URI",
  () =>
    Effect.gen(function* () {
      const { remote, test } = yield* started({ transport: "2026-07-28" });
      yield* test.listTools({ as: "u1" });
      remote.received.length = 0;
      const called = yield* test.callTool("notes.echo", { text: "hi" }, { as: "u1" });
      expect(called).toMatchObject({ isError: false, text: "hi" });
      const built = yield* rpc(
        test,
        "prompts/get",
        { name: "notes.summarise", arguments: { note: "readme" } },
        "notes.summarise",
      );
      expect(built.error).toBeUndefined();
      const read = yield* rpc(
        test,
        "resources/read",
        { uri: "notes://pages/café" },
        "=?base64?bm90ZXM6Ly9wYWdlcy9jYWbDqQ==?=",
      );
      expect(read.result?.["contents"]).toEqual([
        {
          uri: "notes://pages/café",
          mimeType: "text/plain",
          text: "contents of notes://pages/café",
        },
      ]);
      expect(remote.received.map((request) => [request.rpc, request.mcpName])).toEqual([
        ["tools/call", "echo"],
        ["prompts/get", "summarise"],
        ["resources/read", "=?base64?bm90ZXM6Ly9wYWdlcy9jYWbDqQ==?="],
      ]);
    }).pipe(Effect.scoped),
);

Access.declare({ public: ["/mcp"] });
const accounts = Accounts.declare({
  app: { notes: Provider.apiKey({ name: "Notes", label: "Key", hosts: ["remote.example.test"] }) },
});

const revised = {
  ...archive,
  definition: {
    ...archive.definition,
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "ID of the note to archive" } },
    },
  },
};

const linked = Effect.gen(function* () {
  const tools = [archive];
  const remote = upstream({ transport: "2026-07-28", tools });
  const test = yield* Testing.make(
    proxied({ http: Effect.map(accounts.app.notes, (account) => account.http) }),
    { http: remote.http, tokens: { notes: "app-key" }, print: "none" },
  );
  return { test, remote, tools };
});

const appAccount = Effect.gen(function* () {
  const { test, remote, tools } = yield* linked;
  const describe = rpc(test, "executor/describe", { name: "notes.archive" });
  const call = (revision: string) =>
    rpc(test, "tools/call", { name: "notes.archive", arguments: { id: "1" } }, "notes.archive", {
      revision,
    });
  const initial = yield* test.listTools();
  yield* test.advance(`${RemoteMcp.LISTING_FRESH_FOR_MS} millis`);
  const listed = yield* test.listTools({ as: "u1" });
  const before = listed[0]?.meta["io.executor/revision"];
  expect(typeof before).toBe("string");
  expect(before).toBe(initial[0]?.meta["io.executor/revision"]);
  tools[0] = revised;
  const shared = yield* test.listTools();
  const current = shared[0]?.meta["io.executor/revision"];
  expect(typeof current).toBe("string");
  expect(current).not.toBe(before);
  remote.received.length = 0;
  return { test, tools, remote, describe, call, before: String(before), current: String(current) };
});

it.effect("a member sees a refreshed app account schema on describe before the next call", () =>
  Effect.gen(function* () {
    const { describe, current, remote } = yield* appAccount;
    expect((yield* describe).result?.["tool"]).toMatchObject({
      inputSchema: revised.definition.inputSchema,
      _meta: { "io.executor/revision": current },
    });
    expect(remote.received.filter((request) => request.rpc === "tools/list")).toHaveLength(1);
    expect(remote.received.every((request) => request.authorization === "Bearer app-key")).toBe(
      true,
    );
    remote.received.length = 0;
    yield* describe;
    expect(remote.received).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("revision drift refreshes even a warm listing once before dispatching a write", () =>
  Effect.gen(function* () {
    const { remote, call, before, current, describe } = yield* appAccount;
    expect((yield* call(current)).result?.["content"]).toEqual([
      { type: "text", text: "archived 1" },
    ]);
    expect(remote.received.map(({ rpc }) => rpc)).toEqual([
      "server/discover",
      "tools/list",
      "tools/call",
    ]);
    remote.received.length = 0;
    expect((yield* describe).result?.["tool"]).toMatchObject({
      inputSchema: revised.definition.inputSchema,
    });
    expect(remote.received).toEqual([]);
    expect((yield* call(before)).result).toMatchObject({
      isError: true,
      content: [{ type: "text", text: "The tool notes.archive changed since it was listed" }],
    });
    expect(remote.received.map(({ rpc }) => rpc)).toEqual(["server/discover", "tools/list"]);
  }).pipe(Effect.scoped),
);

it.effect("a removed tool cannot pass a revision check on this or a subsequent call", () =>
  Effect.gen(function* () {
    const { tools, remote, call, current } = yield* appAccount;
    tools.length = 0;
    expect((yield* call(current)).result?.["isError"]).toBe(true);
    expect((yield* call(current)).result?.["isError"]).toBe(true);
    expect(remote.received.some((request) => request.rpc === "tools/call")).toBe(false);
  }).pipe(Effect.scoped),
);

it.effect("a protocol error in a dispatched tool's answer never repeats the write", () =>
  Effect.gen(function* () {
    const { test, remote } = yield* started({
      transport: "2026-07-28",
      tools: [
        { ...archive, answer: () => ({ error: { code: -32022, message: "unsupported version" } }) },
      ],
    });
    const called = yield* test.callTool("notes.archive", { id: "1" }, { as: "u1" });
    expect(called.isError).toBe(true);
    expect(remote.received.map(({ rpc }) => rpc)).toEqual(["server/discover", "tools/call"]);
  }).pipe(Effect.scoped),
);

it.effect("an old approval cannot dispatch against the member's still-warm former listing", () =>
  Effect.gen(function* () {
    const { remote, call, before } = yield* appAccount;
    expect((yield* call(before)).result?.["isError"]).toBe(true);
    expect(remote.received.map(({ rpc }) => rpc)).toEqual(["server/discover", "tools/list"]);
  }).pipe(Effect.scoped),
);

it.effect("a failed refresh cannot authorize a write or use another caller's listing", () =>
  Effect.gen(function* () {
    const { remote, call, current, test } = yield* appAccount;
    yield* test.unlink("notes");
    expect((yield* call(current)).result?.["isError"]).toBe(true);
    expect(remote.received).toEqual([]);
  }).pipe(Effect.scoped),
);

const routed = {
  ...archive,
  definition: {
    ...archive.definition,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", "x-mcp-header": "Note" },
        settings: {
          type: "object",
          properties: {
            copy: { type: "boolean", "x-mcp-header": "Copy" },
            count: { type: "integer", "x-mcp-header": "Count" },
            user: { type: "string", "x-mcp-header": "User" },
          },
        },
      },
    },
  },
};

it.effect(
  "a stored tool mirrors only annotated arguments, including nested and provided values",
  () =>
    Effect.gen(function* () {
      const { test, remote } = yield* started(
        { transport: "2026-07-28", tools: [routed] },
        { provided: { id: Effect.succeed("café") } },
      );
      yield* test.listTools({ as: "u1" });
      yield* test.advance(`${RemoteMcp.LISTING_FRESH_FOR_MS} millis`);
      remote.received.length = 0;
      const called = yield* test.callTool(
        "notes.archive",
        { id: "ignored", settings: { count: 0, copy: false }, other: "private" },
        { as: "u1" },
      );
      expect(called).toMatchObject({ isError: false, text: "archived café" });
      expect(remote.received.map((request) => request.parameters)).toEqual([
        {
          "mcp-param-note": "=?base64?Y2Fmw6k=?=",
          "mcp-param-count": "0",
          "mcp-param-copy": "false",
        },
      ]);
      remote.received.length = 0;
      const invalid = yield* test.callTool(
        "notes.archive",
        { settings: { count: 0.5 } },
        { as: "u1" },
      );
      expect(invalid.isError).toBe(true);
      expect(remote.received).toEqual([]);
    }).pipe(Effect.scoped),
);

for (const transport of ["2025-11-25", "sse"] as const)
  it.effect(`${transport}: routing headers stay off older transports`, () =>
    Effect.gen(function* () {
      const { test, remote } = yield* started({ transport, tools: [routed] });
      yield* test.listTools({ as: "u1" });
      const called = yield* test.callTool("notes.archive", { id: "1" }, { as: "u1" });
      expect(called).toMatchObject({ isError: false, text: "archived 1" });
      const sent = remote.received.filter((request) => request.rpc === "tools/call");
      expect(sent.map(({ mcpName, parameters }) => [mcpName, parameters])).toEqual([
        [undefined, {}],
      ]);
    }).pipe(Effect.scoped),
  );

it.effect("a shared refresh never substitutes an app's tools for a member's own catalog", () =>
  Effect.gen(function* () {
    const { tools, describe, remote, call, current } = yield* appAccount;
    tools[0] = archive;
    expect((yield* describe).result?.["tool"]).toMatchObject({
      inputSchema: archive.definition["inputSchema"],
    });
    expect((yield* call(current)).result).toMatchObject({
      isError: true,
      content: [{ type: "text", text: "The tool notes.archive changed since it was listed" }],
    });
    expect(remote.received.map(({ rpc }) => rpc)).toEqual([
      "server/discover",
      "tools/list",
      "server/discover",
      "tools/list",
    ]);
  }).pipe(Effect.scoped),
);

const misrouted = { type: "string", "x-mcp-header": "Invalid" };
for (const [where, inputSchema] of Object.entries({
  "invalid name": { properties: { id: { type: "string", "x-mcp-header": "note\r\nother" } } },
  root: { "x-mcp-header": "Root" },
  composition: { allOf: [{ properties: { id: misrouted } }] },
  definitions: { $defs: { entry: { properties: { id: misrouted } } } },
  items: { properties: { ids: { type: "array", items: misrouted } } },
}))
  it.effect(`an invalid header annotation cannot dispatch a write (${where})`, () =>
    Effect.gen(function* () {
      const { remote, test } = yield* started({
        transport: "2026-07-28",
        tools: [
          {
            ...archive,
            definition: {
              ...archive.definition,
              inputSchema: { type: "object", ...inputSchema },
            },
          },
        ],
      });
      expect(yield* test.listTools({ as: "u1" })).toEqual([]);
      const extensions = {
        "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] },
      };
      const listed = yield* rpc(test, "tools/list", {}, undefined, { extensions });
      expect(listed.result?.["tools"]).toMatchObject([{ name: "notes.archive" }]);
      remote.received.length = 0;
      const called = yield* rpc(
        test,
        "tools/call",
        { name: "notes.archive", arguments: { id: "1" } },
        "notes.archive",
        { extensions },
      );
      expect(called.result?.["isError"]).toBe(true);
      expect(remote.received).toEqual([]);
    }).pipe(Effect.scoped),
  );

it.effect(
  "revision mismatch bypasses the freshness window even without an app pointer change",
  () =>
    Effect.gen(function* () {
      const { test, remote, tools } = yield* linked;
      const first = yield* test.listTools({ as: "u1" });
      tools[0] = revised;
      const second = yield* test.listTools({ as: "u2" });
      const revision = second[0]?.meta["io.executor/revision"];
      expect(typeof revision).toBe("string");
      expect(revision).not.toBe(first[0]?.meta["io.executor/revision"]);
      remote.received.length = 0;
      const called = yield* rpc(
        test,
        "tools/call",
        { name: "notes.archive", arguments: { id: "1" } },
        "notes.archive",
        { revision: String(revision) },
      );
      expect(called.result?.["content"]).toEqual([{ type: "text", text: "archived 1" }]);
      expect(remote.received.map(({ rpc }) => rpc)).toEqual([
        "server/discover",
        "tools/list",
        "tools/call",
      ]);
    }).pipe(Effect.scoped),
);
