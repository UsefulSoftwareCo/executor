import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { McpServer, RemoteMcp } from "apps";
import * as Testing from "apps/testing";
import { type Duration, Effect, Exit, Fiber, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClient, type HttpClientRequest, HttpClientResponse } from "effect/http";

const echo = {
  name: "echo",
  description: "Echo the text back",
  inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
};

const server = McpServer.layerHttpRequestScoped({
  name: "remote-reuse",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
});

const proxied = (options: Partial<RemoteMcp.Options<HttpClient.HttpClient>> = {}) =>
  RemoteMcp.proxy({
    url: "https://remote.example.test/mcp",
    prefix: "remote",
    description: "A remote the part reuses.",
    ...options,
  }).pipe(Layer.provide(server));

const bodyOf = (request: HttpClientRequest.HttpClientRequest) =>
  request.body._tag === "Uint8Array" ? JSON.parse(new TextDecoder().decode(request.body.body)) : {};

const json = (request: HttpClientRequest.HttpClientRequest, body: object, session?: string) =>
  HttpClientResponse.fromWeb(
    request,
    new Response(JSON.stringify({ jsonrpc: "2.0", ...body }), {
      headers: {
        "content-type": "application/json",
        ...(session === undefined ? {} : { "mcp-session-id": session }),
      },
    }),
  );

/** What a fake remote was asked: each JSON-RPC method, and each DELETE, in order. */
const asked = () => {
  const seen: Array<string> = [];
  const ids: Array<string> = [];
  return {
    seen,
    ids,
    count: (method: string) => seen.filter((entry) => entry === method).length,
  };
};

/**
 * A remote that speaks only 2025-11-25 and opens a numbered session at each `initialize`. A
 * session in `expired` is answered 404, as the specification says a server answers a session it
 * no longer knows.
 */
const older = (
  log: ReturnType<typeof asked>,
  options: {
    readonly expired?: Set<string>;
    readonly instructions?: string;
    readonly listDelay?: Duration.Input;
    readonly callDelay?: Duration.Input;
    /** The tool `tools/list` answers, read each time so a test can change it between listings. */
    readonly definition?: (() => AnsweredTool) | undefined;
  } = {},
) => {
  let sessions = 0;
  return HttpClient.make((request) =>
    Effect.gen(function* () {
      if (request.method === "DELETE") {
        log.seen.push("DELETE");
        return HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }));
      }
      if (request.method !== "POST")
        return HttpClientResponse.fromWeb(request, new Response("No stream", { status: 405 }));
      const message = bodyOf(request);
      const session = request.headers["mcp-session-id"];
      if (session !== undefined && options.expired?.has(session)) {
        log.seen.push(`expired ${message.method}`);
        return HttpClientResponse.fromWeb(request, new Response(null, { status: 404 }));
      }
      if (message.id === undefined) {
        if (message.method === "notifications/cancelled")
          log.seen.push(`cancelled ${message.params.requestId} on ${session}`);
        return HttpClientResponse.fromWeb(request, new Response(null, { status: 202 }));
      }
      log.seen.push(message.method);
      if (message.method === "tools/call") log.ids.push(message.id);
      switch (message.method) {
        case "initialize":
          sessions += 1;
          return json(
            request,
            {
              id: message.id,
              result: {
                protocolVersion: "2025-11-25",
                capabilities: { tools: {} },
                serverInfo: { name: "older", version: "1.0.0" },
                ...(options.instructions === undefined
                  ? {}
                  : { instructions: options.instructions }),
              },
            },
            `s${sessions}`,
          );
        case "tools/list":
          if (options.listDelay !== undefined) yield* Effect.sleep(options.listDelay);
          return json(request, {
            id: message.id,
            result: { tools: [options.definition?.() ?? echo] },
          });
        case "tools/call":
          if (options.callDelay !== undefined) yield* Effect.sleep(options.callDelay);
          return json(request, {
            id: message.id,
            result: {
              content: [{ type: "text", text: `${session}:${message.params.arguments.text}` }],
            },
          });
        default:
          return json(request, {
            id: message.id,
            error: { code: -32601, message: "Method not found" },
          });
      }
    }),
  );
};

interface AnsweredTool {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema?: unknown;
  readonly annotations?: Readonly<Record<string, unknown>>;
  readonly _meta?: Readonly<Record<string, unknown>>;
}

interface Answered {
  readonly result?: {
    readonly tools?: ReadonlyArray<AnsweredTool>;
    readonly tool?: AnsweredTool | null;
    readonly instructions?: string;
    readonly content?: ReadonlyArray<{ readonly text?: string }>;
    readonly isError?: boolean;
  };
  readonly error?: { readonly message: string };
}

const rpc = (
  test: Testing.TestApp,
  method: string,
  params: Record<string, unknown>,
  options: {
    readonly executor?: boolean;
    readonly as?: string;
    /** The revision the caller was listed with, as Executor sends it on a call. */
    readonly revision?: string;
    /** The call as Executor describes it to the app. */
    readonly call?: Readonly<Record<string, unknown>>;
  } = {},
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
          ...(typeof params["name"] === "string" ? { "mcp-name": params["name"] } : {}),
          ...(options.call !== undefined
            ? { "x-executor-call": JSON.stringify(options.call) }
            : options.executor === true
              ? { "x-executor-call": JSON.stringify({ kind: "internal", via: "listing" }) }
              : options.revision === undefined
                ? {}
                : { "x-executor-call": JSON.stringify({ revision: options.revision }) }),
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
      { as: options.as ?? "u1" },
    );
    return (yield* Effect.promise(() => response.json())) as Answered;
  });

it.effect("calls to a 2025-11-25 remote share one session, opened once, never ended per call", () =>
  Effect.gen(function* () {
    const log = asked();
    const test = yield* Testing.make(proxied(), { http: older(log), print: "none" });
    yield* test.listTools({ as: "u1" });
    log.seen.length = 0;
    const answers: Array<string | undefined> = [];
    for (const text of ["a", "b", "c", "d", "e"])
      answers.push((yield* test.callTool("remote.echo", { text }, { as: "u1" })).text);
    expect(answers).toEqual(["s2:a", "s2:b", "s2:c", "s2:d", "s2:e"]);
    expect(log.count("initialize")).toBe(1);
    expect(log.count("tools/call")).toBe(5);
    expect(log.count("DELETE")).toBe(0);
  }).pipe(Effect.scoped),
);

it.effect("each member's calls go on a session of their own", () =>
  Effect.gen(function* () {
    const log = asked();
    const test = yield* Testing.make(proxied({ http: HttpClient.HttpClient }), {
      http: older(log),
      print: "none",
    });
    const first = yield* test.callTool("remote.echo", { text: "x" }, { as: "u1" });
    const second = yield* test.callTool("remote.echo", { text: "y" }, { as: "u2" });
    const again = yield* test.callTool("remote.echo", { text: "z" }, { as: "u1" });
    expect(first.text?.split(":")[0]).not.toBe(second.text?.split(":")[0]);
    expect(again.text?.split(":")[0]).toBe(first.text?.split(":")[0]);
    expect(log.count("initialize")).toBe(3);
  }).pipe(Effect.scoped),
);

it.effect("one member's client sessions each go on a remote session of their own", () =>
  Effect.gen(function* () {
    const log = asked();
    const test = yield* Testing.make(proxied({ http: HttpClient.HttpClient }), {
      http: older(log),
      print: "none",
    });
    yield* test.listTools({ as: "u1" });
    log.seen.length = 0;
    const sessionOf = (text: string | undefined) => text?.split(":")[0];
    const first = yield* test.callTool("remote.echo", { text: "x" }, { as: "u1", session: "a" });
    const second = yield* test.callTool("remote.echo", { text: "y" }, { as: "u1", session: "b" });
    const again = yield* test.callTool("remote.echo", { text: "z" }, { as: "u1", session: "a" });
    const later = yield* test.callTool("remote.echo", { text: "w" }, { as: "u1", session: "b" });
    expect(sessionOf(first.text)).not.toBe(sessionOf(second.text));
    expect(sessionOf(again.text)).toBe(sessionOf(first.text));
    expect(sessionOf(later.text)).toBe(sessionOf(second.text));
    expect(log.count("initialize")).toBe(2);
    expect(log.count("DELETE")).toBe(0);
  }).pipe(Effect.scoped),
);

it.effect("each member of an open remote goes on a session of their own", () =>
  Effect.gen(function* () {
    const log = asked();
    const test = yield* Testing.make(proxied(), { http: older(log), print: "none" });
    const first = yield* test.callTool("remote.echo", { text: "x" }, { as: "u1", session: "a" });
    const second = yield* test.callTool("remote.echo", { text: "y" }, { as: "u2", session: "a" });
    expect(first.text?.split(":")[0]).not.toBe(second.text?.split(":")[0]);
  }).pipe(Effect.scoped),
);

it.effect("a call that comes from no client session opens its own remote session and ends it", () =>
  Effect.gen(function* () {
    const log = asked();
    const test = yield* Testing.make(proxied(), { http: older(log), print: "none" });
    yield* test.listTools({ as: "u1" });
    log.seen.length = 0;
    const first = yield* rpc(test, "tools/call", { name: "remote.echo", arguments: { text: "x" } });
    const second = yield* rpc(test, "tools/call", {
      name: "remote.echo",
      arguments: { text: "y" },
    });
    const sessionOf = (answer: Answered) => answer.result?.content?.[0]?.text?.split(":")[0];
    expect(sessionOf(first)).not.toBe(sessionOf(second));
    expect(log.count("initialize")).toBe(2);
    expect(log.count("DELETE")).toBe(2);
  }).pipe(Effect.scoped),
);

it.effect(
  "a session the remote no longer knows (404) is opened again and the call sent once more",
  () =>
    Effect.gen(function* () {
      const log = asked();
      const expired = new Set<string>();
      const test = yield* Testing.make(proxied(), {
        http: older(log, { expired }),
        print: "none",
      });
      yield* test.listTools({ as: "u1" });
      expect((yield* test.callTool("remote.echo", { text: "a" }, { as: "u1" })).text).toBe("s2:a");
      expired.add("s2");
      log.seen.length = 0;
      const after = yield* test.callTool("remote.echo", { text: "b" }, { as: "u1" });
      expect(after.isError).toBe(false);
      expect(after.text).toBe("s3:b");
      expect(log.seen).toEqual(["expired tools/call", "initialize", "tools/call"]);
    }).pipe(Effect.scoped),
);

it.effect(
  "concurrent listings by one caller reach the remote once, and a repeat within the freshness window is answered again",
  () =>
    Effect.gen(function* () {
      const log = asked();
      const test = yield* Testing.make(proxied(), {
        http: older(log, { listDelay: "1 second" }),
        print: "none",
      });
      const listings = yield* Effect.forkChild(
        Effect.forEach(Array.from({ length: 10 }), () => test.listTools({ as: "u1" }), {
          concurrency: "unbounded",
        }),
      );
      yield* test.advance("2 seconds");
      const listed = yield* Fiber.join(listings);
      expect(listed.map((tools) => tools.map((tool) => tool.name))).toEqual(
        Array.from({ length: 10 }, () => ["remote.echo"]),
      );
      expect(log.count("tools/list")).toBe(1);
      yield* test.listTools({ as: "u1" });
      expect(log.count("tools/list")).toBe(1);
      yield* test.advance(`${RemoteMcp.LISTING_FRESH_FOR_MS} millis`);
      const relisting = yield* Effect.forkChild(test.listTools({ as: "u1" }));
      yield* test.advance("2 seconds");
      yield* Fiber.join(relisting);
      expect(log.count("tools/list")).toBe(2);
    }).pipe(Effect.scoped),
);

it.effect("members never share a listing", () =>
  Effect.gen(function* () {
    const log = asked();
    const test = yield* Testing.make(proxied({ http: HttpClient.HttpClient }), {
      http: older(log),
      print: "none",
    });
    yield* test.listTools({ as: "u1" });
    yield* test.listTools({ as: "u2" });
    yield* test.listTools({ as: "u1" });
    expect(log.count("tools/list")).toBe(2);
  }).pipe(Effect.scoped),
);

it.effect("a caller who stops waiting does not fail the listing others wait for", () =>
  Effect.gen(function* () {
    const log = asked();
    const test = yield* Testing.make(proxied(), {
      http: older(log, { listDelay: "5 seconds" }),
      print: "none",
    });
    const leaving = yield* Effect.forkChild(test.listTools({ as: "u1" }));
    const staying = yield* Effect.forkChild(test.listTools({ as: "u1" }));
    yield* test.advance("1 second");
    yield* Fiber.interrupt(leaving);
    yield* test.advance("5 seconds");
    const listed = yield* Fiber.join(staying);
    expect(listed.map((tool) => tool.name)).toEqual(["remote.echo"]);
    expect(log.count("tools/list")).toBe(1);
  }).pipe(Effect.scoped),
);

it.effect(
  "a call carrying the revision of a listing the tool has changed since is refused, and one with the current revision runs",
  () =>
    Effect.gen(function* () {
      const log = asked();
      let definition: AnsweredTool = echo;
      const test = yield* Testing.make(proxied(), {
        http: older(log, { definition: () => definition }),
        print: "none",
      });
      const revisionOf = (
        tools: ReadonlyArray<{ readonly meta: Readonly<Record<string, unknown>> }>,
      ) => tools[0]?.meta["io.executor/revision"];
      const first = revisionOf(yield* test.listTools({ as: "u1" }));
      expect(typeof first).toBe("string");
      definition = {
        ...echo,
        inputSchema: {
          type: "object",
          properties: { text: { type: "string" }, loud: { type: "boolean" } },
          required: ["text"],
        },
      };
      yield* test.advance(`${RemoteMcp.LISTING_FRESH_FOR_MS} millis`);
      const second = revisionOf(yield* test.listTools({ as: "u1" }));
      expect(second, "a change to what the tool sends changes its revision").not.toBe(first);
      const stale = yield* rpc(
        test,
        "tools/call",
        { name: "remote.echo", arguments: { text: "x" } },
        { revision: String(first) },
      );
      expect(stale.result?.isError, "a call with the earlier listing's revision is refused").toBe(
        true,
      );
      expect(stale.result?.content?.[0]?.text).toBe(
        "The tool remote.echo changed since it was listed",
      );
      const current = yield* rpc(
        test,
        "tools/call",
        { name: "remote.echo", arguments: { text: "y" } },
        { revision: String(second) },
      );
      expect(current.result?.isError).not.toBe(true);
      expect(current.result?.content?.[0]?.text?.endsWith(":y")).toBe(true);
    }).pipe(Effect.scoped),
);

it.effect(
  "a copy of the app checks a call against the stored listing once its own listing is past the fresh window, so another copy's newer listing is honoured",
  () =>
    Effect.gen(function* () {
      const log = asked();
      let definition: AnsweredTool = echo;
      const http = older(log, { definition: () => definition });
      const database = join(mkdtempSync(join(tmpdir(), "remote-reuse-")), "app.sqlite");
      const now = new Date("2026-01-01T00:00:00Z");
      const first = yield* Testing.make(proxied(), { http, database, now, print: "none" });
      const second = yield* Testing.make(proxied(), { http, database, now, print: "none" });
      const revisionOf = (
        tools: ReadonlyArray<{ readonly meta: Readonly<Record<string, unknown>> }>,
      ) => tools[0]?.meta["io.executor/revision"];
      const earlier = revisionOf(yield* first.listTools({ as: "u1" }));
      expect(typeof earlier).toBe("string");
      definition = {
        ...echo,
        inputSchema: {
          type: "object",
          properties: { text: { type: "string" }, loud: { type: "boolean" } },
          required: ["text"],
        },
      };
      yield* first.advance(`${RemoteMcp.LISTING_FRESH_FOR_MS} millis`);
      const newer = revisionOf(yield* second.listTools({ as: "u1" }));
      expect(newer, "the other copy lists the changed tool under a new revision").not.toBe(earlier);
      const current = yield* rpc(
        first,
        "tools/call",
        { name: "remote.echo", arguments: { text: "y" } },
        { revision: String(newer) },
      );
      expect(
        current.result?.isError,
        "a call with the other copy's newer revision runs on the copy whose own listing is stale",
      ).not.toBe(true);
      expect(current.result?.content?.[0]?.text?.endsWith(":y")).toBe(true);
      const stale = yield* rpc(
        first,
        "tools/call",
        { name: "remote.echo", arguments: { text: "x" } },
        { revision: String(earlier) },
      );
      expect(
        stale.result?.content?.[0]?.text,
        "a call with the revision this copy listed earlier is refused once the stored listing is newer",
      ).toBe("The tool remote.echo changed since it was listed");
    }).pipe(Effect.scoped),
);

it.effect(
  "Executor's own listing carries summaries, and executor/describe answers a tool's whole record",
  () =>
    Effect.gen(function* () {
      const test = yield* Testing.make(proxied(), { http: older(asked()), print: "none" });
      const listed = yield* rpc(test, "tools/list", {}, { executor: true });
      const summary = listed.result?.tools?.[0];
      expect(summary?.name).toBe("remote.echo");
      expect(summary?.inputSchema).toEqual({ type: "object" });
      expect(summary?._meta?.["io.executor/describe"]).toBe("per-tool");
      const described = yield* rpc(test, "executor/describe", { name: "remote.echo" });
      expect(described.result?.tool?.inputSchema).toEqual(echo.inputSchema);
      expect(described.result?.tool?._meta?.["io.executor/revision"]).toEqual(
        summary?._meta?.["io.executor/revision"],
      );
      const unknown = yield* rpc(test, "executor/describe", { name: "remote.missing" });
      expect(unknown.result?.tool).toBeNull();
    }).pipe(Effect.scoped),
);

it.effect("executor/describe before any listing lists for the caller first", () =>
  Effect.gen(function* () {
    const log = asked();
    const test = yield* Testing.make(proxied(), { http: older(log), print: "none" });
    const described = yield* rpc(test, "executor/describe", { name: "remote.echo" });
    expect(described.result?.tool?.inputSchema).toEqual(echo.inputSchema);
    expect(log.count("tools/list")).toBe(1);
  }).pipe(Effect.scoped),
);

it.effect("timeoutMs bounds a call to the remote", () =>
  Effect.gen(function* () {
    const test = yield* Testing.make(proxied({ timeoutMs: 2_000 }), {
      http: older(asked(), { callDelay: "10 seconds" }),
      print: "none",
    });
    const call = yield* Effect.forkChild(
      Effect.exit(test.callTool("remote.echo", { text: "slow" }, { as: "u1" })),
    );
    yield* test.advance("3 seconds");
    const exit = yield* Fiber.join(call);
    const text = Exit.isSuccess(exit) ? exit.value.text : String(exit.cause);
    expect(text).toContain("did not answer tools/call within 2s");
  }).pipe(Effect.scoped),
);

it("timeoutMs must be a whole number of milliseconds up to the longest a call may run", () => {
  for (const timeoutMs of [0, -1, 1.5, RemoteMcp.MAX_TIMEOUT_MS + 1])
    expect(() => proxied({ timeoutMs })).toThrow("timeoutMs");
});

it.effect(
  "an open remote's instructions are kept for every caller, not only the one who listed",
  () =>
    Effect.gen(function* () {
      const test = yield* Testing.make(proxied(), {
        http: older(asked(), { instructions: "Use echo to repeat text." }),
        print: "none",
      });
      yield* test.listTools({ as: "u1" });
      const discovered = yield* rpc(test, "server/discover", {}, { as: "u2" });
      expect(JSON.stringify(discovered.result)).toContain("Use echo to repeat text.");
    }).pipe(Effect.scoped),
);

it.effect(
  "calls on one kept session carry ids of their own, and a call the caller stops waiting for is cancelled on it",
  () =>
    Effect.gen(function* () {
      const log = asked();
      const test = yield* Testing.make(proxied(), {
        http: older(log, { callDelay: "10 seconds" }),
        print: "none",
      });
      const calls = yield* Effect.forkChild(
        Effect.forEach(["a", "b"], (text) => test.callTool("remote.echo", { text }, { as: "u1" }), {
          concurrency: "unbounded",
        }),
      );
      yield* test.advance("11 seconds");
      const answered = yield* Fiber.join(calls);
      expect(answered.map((answer) => answer.text)).toEqual(["s2:a", "s2:b"]);
      expect(new Set(log.ids).size).toBe(2);
      const stopped = yield* Effect.forkChild(
        test.callTool("remote.echo", { text: "c" }, { as: "u1" }),
      );
      yield* test.advance("1 second");
      yield* Fiber.interrupt(stopped);
      const last = log.ids.at(-1);
      expect(log.seen).toContain(`cancelled ${last} on s2`);
      expect(log.count("initialize")).toBe(2);
    }).pipe(Effect.scoped),
);

it.effect("every request of one call without a client session goes on one remote session", () =>
  Effect.gen(function* () {
    const log = asked();
    const test = yield* Testing.make(proxied(), { http: older(log), print: "none" });
    yield* test.listTools({ as: "u1" });
    log.seen.length = 0;
    const called = (invocation: string) =>
      rpc(
        test,
        "tools/call",
        { name: "remote.echo", arguments: { text: "x" } },
        { call: { kind: "internal", via: "schedule", invocation } },
      ).pipe(Effect.map((answer) => answer.result?.content?.[0]?.text));
    const first = yield* called("run-1");
    expect(yield* called("run-1")).toBe(first);
    expect(yield* called("run-2")).not.toBe(first);
    expect(log.count("initialize")).toBe(2);
  }).pipe(Effect.scoped),
);
