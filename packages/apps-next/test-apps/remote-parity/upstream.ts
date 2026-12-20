/**
 * A remote MCP server for the parity tests, behind an `HttpClient` the test app is given: one
 * catalog of tools (paged), resources, resource templates and prompts, served over 2026-07-28,
 * 2025-11-25 (Streamable HTTP with a session) or the HTTP+SSE transport of 2024-11-05. It
 * records every request it receives, and a tool may ask the client something mid-call. Over
 * 2026-07-28 it refuses a request whose `Mcp-Method` or `Mcp-Name` does not name what its body
 * names, as spec-strict servers do.
 */
import { Effect } from "effect";
import { McpServer } from "effect/ai";
import { HttpClient, type HttpClientRequest, HttpClientResponse } from "effect/http";

export type Transport = "2026-07-28" | "2025-11-25" | "sse";

export interface Received {
  readonly method: string;
  readonly path: string;
  /** The JSON-RPC method, or `answer` for the client's answer to the server's own request. */
  readonly rpc: string | undefined;
  readonly authorization: string | undefined;
  /** The `Mcp-Name` header, as sent. */
  readonly mcpName: string | undefined;
  readonly parameters: Readonly<Record<string, string>>;
}

type Json = Record<string, unknown>;

/** What a tool call answers: a result, or a JSON-RPC error. */
type Answered = { readonly result: Json } | { readonly error: { code: number; message: string } };

/** A tool's behavior: its answer, after asking the client `ask` when it is set. */
interface Tool {
  readonly definition: Json;
  readonly ask?: { readonly method: string; readonly params: Json } | undefined;
  /** Never answers, as a call still running when the caller gives up. */
  readonly hang?: boolean | undefined;
  readonly answer: (args: Json, asked: Json | undefined) => Answered;
}

export interface UpstreamOptions {
  readonly transport: Transport;
  /** The origin and path the part is given; `sse` serves its stream here and posts beside it. */
  readonly url?: string | undefined;
  /** Tools per page of `tools/list`; every tool on one page when unset. */
  readonly pageSize?: number | undefined;
  readonly tools?: ReadonlyArray<Tool> | undefined;
  /** An HTTP status every request answers with instead, with its headers. */
  readonly refuse?: { readonly status: number; readonly headers?: Json | undefined } | undefined;
  /** A same-origin path the part's address redirects to (307), as a server that moved. */
  readonly movedTo?: string | undefined;
  readonly instructions?: string | undefined;
  /** The address an HTTP+SSE stream names to post to; beside its own path when unset. */
  readonly endpoint?: string | undefined;
}

const text = (value: string) => ({ content: [{ type: "text", text: value }] });

export const echo: Tool = {
  definition: {
    name: "echo",
    description: "Echo the text back",
    inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    annotations: { readOnlyHint: true },
  },
  answer: (args) => ({ result: text(String(args["text"])) }),
};

export const archive: Tool = {
  definition: {
    name: "archive",
    description: "Archive a record",
    inputSchema: { type: "object", properties: { id: { type: "string" } } },
    annotations: { destructiveHint: true },
  },
  answer: (args) => ({ result: text(`archived ${String(args["id"])}`) }),
};

export const failing: Tool = {
  definition: { name: "failing", inputSchema: { type: "object" } },
  answer: () => ({ result: { ...text("the record is locked"), isError: true } }),
};

/** A tool that asks the person to confirm before it answers, as a 2025-11-25 server does. */
export const confirm: Tool = {
  definition: {
    name: "confirm",
    description: "Ask before deleting",
    inputSchema: { type: "object" },
  },
  ask: {
    method: "elicitation/create",
    params: {
      mode: "form",
      message: "Delete everything?",
      requestedSchema: { type: "object", properties: { sure: { type: "boolean" } } },
    },
  },
  answer: (_args, asked) =>
    asked !== undefined && "error" in asked
      ? { result: { ...text("could not ask the person"), isError: true } }
      : { result: text("deleted") },
};

/** A tool that never answers. */
export const stalled: Tool = {
  definition: { name: "stalled", inputSchema: { type: "object" } },
  hang: true,
  answer: () => ({ result: { content: [] } }),
};

/** Numbered tools, to page through. */
export const numbered = (count: number): ReadonlyArray<Tool> =>
  Array.from({ length: count }, (_, index) => ({
    definition: { name: `tool_${index + 1}`, inputSchema: { type: "object" } },
    answer: () => ({ result: text(`tool ${index + 1}`) }),
  }));

const resources = [
  { uri: "notes://readme", name: "Readme", mimeType: "text/markdown" },
  { uri: "notes://changelog", name: "Changelog", mimeType: "text/markdown" },
];
const templates = [{ uriTemplate: "notes://pages/{page}", name: "A page", mimeType: "text/plain" }];
const prompts = [
  {
    name: "summarise",
    description: "Summarise a note",
    arguments: [{ name: "note", required: true }],
  },
];

/** The result of each request the catalog answers; `undefined` for a method it lacks. */
const catalogAnswer = (
  method: string,
  params: Json,
  options: UpstreamOptions,
): Answered | undefined => {
  switch (method) {
    case "tools/list": {
      const tools = (options.tools ?? [echo]).map((tool) => tool.definition);
      const size = options.pageSize ?? tools.length;
      const start = typeof params["cursor"] === "string" ? Number(params["cursor"]) : 0;
      const next = start + size < tools.length ? { nextCursor: String(start + size) } : {};
      return { result: { tools: tools.slice(start, start + size), ...next } };
    }
    case "resources/list":
      return { result: { resources } };
    case "resources/templates/list":
      return { result: { resourceTemplates: templates } };
    case "resources/read": {
      const uri = String(params["uri"]);
      const known =
        resources.some((resource) => resource.uri === uri) || uri.startsWith("notes://pages/");
      return known
        ? { result: { contents: [{ uri, mimeType: "text/plain", text: `contents of ${uri}` }] } }
        : { error: { code: -32002, message: `Resource ${uri} not found` } };
    }
    case "prompts/list":
      return { result: { prompts } };
    case "prompts/get": {
      const args = (params["arguments"] ?? {}) as Json;
      return {
        result: {
          description: "Summarise a note",
          messages: [
            {
              role: "user",
              content: { type: "text", text: `Summarise ${String(args["note"])}` },
            },
          ],
        },
      };
    }
    case "completion/complete": {
      const argument = params["argument"] as Json;
      const values = ["readme", "roadmap", "changelog"].filter((value) =>
        value.startsWith(String(argument["value"])),
      );
      return { result: { completion: { values, total: values.length, hasMore: false } } };
    }
    case "ping":
      return { result: {} };
    default:
      return undefined;
  }
};

/** The body parameter `Mcp-Name` must name for `method`, as MCP 2026-07-28 routes requests. */
const routedBy = (method: unknown) =>
  method === "tools/call" || method === "prompts/get"
    ? "name"
    : method === "resources/read"
      ? "uri"
      : undefined;

/** Why a spec-strict 2026-07-28 server refuses the request's routing headers, if it does. */
const headerMismatch = (request: HttpClientRequest.HttpClientRequest, message: Json) => {
  if (request.headers["mcp-method"] !== message["method"])
    return "Mcp-Method header does not match request method";
  const key = routedBy(message["method"]);
  if (key === undefined) return undefined;
  const header = request.headers["mcp-name"];
  const named = ((message["params"] ?? {}) as Json)[key];
  return header !== undefined && McpServer.decodeNameHeader(header) === named
    ? undefined
    : "Mcp-Name header does not match request parameters";
};

const bodyOf = (request: HttpClientRequest.HttpClientRequest): Json =>
  request.body._tag === "Uint8Array"
    ? (JSON.parse(new TextDecoder().decode(request.body.body)) as Json)
    : {};

const respond = (
  request: HttpClientRequest.HttpClientRequest,
  body: BodyInit | null,
  init: ResponseInit,
) => HttpClientResponse.fromWeb(request, new Response(body, init));

const event = (data: unknown, name?: string) =>
  `${name === undefined ? "" : `event: ${name}\n`}data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`;

/** One open event stream, written to as the server answers. */
const openStream = (changed: () => void) => {
  const encoder = new TextEncoder();
  const state: {
    controller?: ReadableStreamDefaultController<Uint8Array>;
    cancelled: boolean;
    closed: boolean;
  } = { cancelled: false, closed: false };
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => {
      state.controller = controller;
    },
    cancel: () => {
      state.cancelled = true;
      changed();
    },
  });
  return {
    body,
    state,
    write: (chunk: string) => {
      if (!state.cancelled && !state.closed) state.controller?.enqueue(encoder.encode(chunk));
    },
    close: () => {
      if (state.cancelled || state.closed) return;
      state.closed = true;
      state.controller?.close();
      changed();
    },
  };
};

export const upstream = (options: UpstreamOptions) => {
  const url = new URL(options.url ?? "https://remote.example.test/mcp");
  const received: Array<Received> = [];
  const tools = options.tools ?? [echo];
  /** Answers the client sent to the server's own requests, by id. */
  const answers = new Map<string | number, (answer: Json) => void>();
  const streams: Array<ReturnType<typeof openStream>> = [];
  const sessions = { opened: 0, closed: 0 };
  /** Waiting for every stream, and every session unless the client keeps them, to have ended. */
  const ending: Array<{ readonly sessionsToo: boolean; readonly resolve: () => void }> = [];
  const allEnded = (sessionsToo: boolean) =>
    streams.every((stream) => stream.state.cancelled || stream.state.closed) &&
    (options.transport === "sse" || !sessionsToo || sessions.closed === sessions.opened);
  const changed = () => {
    for (const waiting of ending.splice(0))
      if (allEnded(waiting.sessionsToo)) waiting.resolve();
      else ending.push(waiting);
  };
  /**
   * Settles once every stream ended and every session the client opened is closed; with
   * `sessionsToo: false`, once every stream ended, for a client that keeps its sessions open.
   */
  const ended = ({ sessionsToo = true }: { readonly sessionsToo?: boolean } = {}) =>
    new Promise<void>((resolve) => {
      ending.push({ sessionsToo, resolve });
      changed();
    });
  /** Settles when a call to a tool that never answers has arrived. */
  const arrived: { resolve?: () => void } = {};
  const reached = new Promise<void>((resolve) => {
    arrived.resolve = resolve;
  });

  /** Ask the client `ask` on `write`, and wait for its answer. */
  const asking = (ask: NonNullable<Tool["ask"]>, write: (chunk: string) => void) =>
    new Promise<Json>((resolve) => {
      const id = `ask-${answers.size + 1}`;
      answers.set(id, resolve);
      write(event({ jsonrpc: "2.0", id, method: ask.method, params: ask.params }));
    });

  /** The answer to one JSON-RPC request, after any question its tool asks on `write`. */
  const answerOf = async (
    message: Json,
    write: ((chunk: string) => void) | undefined,
  ): Promise<Answered> => {
    const method = String(message["method"]);
    const params = (message["params"] ?? {}) as Json;
    if (method === "tools/call") {
      const tool = tools.find((found) => found.definition["name"] === params["name"]);
      if (tool === undefined) return { error: { code: -32602, message: "Unknown tool" } };
      const args = (params["arguments"] ?? {}) as Json;
      if (tool.hang === true) {
        arrived.resolve?.();
        return new Promise<Answered>(() => {});
      }
      const asked =
        tool.ask !== undefined && write !== undefined ? await asking(tool.ask, write) : undefined;
      return tool.answer(args, asked);
    }
    if (method === "initialize")
      return {
        result: {
          protocolVersion: options.transport === "sse" ? "2024-11-05" : "2025-11-25",
          capabilities: { tools: {}, resources: {}, prompts: {}, completions: {} },
          serverInfo: { name: "notes", title: "Notes", version: "1.0.0" },
          ...(options.instructions === undefined ? {} : { instructions: options.instructions }),
        },
      };
    return (
      catalogAnswer(method, params, options) ?? {
        error: { code: -32601, message: `Method not found: ${method}` },
      }
    );
  };

  const modern = (request: HttpClientRequest.HttpClientRequest, message: Json) =>
    Effect.promise(async () => {
      const method = String(message["method"]);
      const mismatch = headerMismatch(request, message);
      if (mismatch !== undefined)
        return respond(
          request,
          JSON.stringify({
            jsonrpc: "2.0",
            id: message["id"],
            error: { code: -32020, message: mismatch },
          }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
      if (method === "server/discover")
        return respond(
          request,
          JSON.stringify({
            jsonrpc: "2.0",
            id: message["id"],
            result: {
              resultType: "complete",
              ttlMs: 0,
              cacheScope: "private",
              supportedVersions: ["2026-07-28"],
              capabilities: { tools: {}, resources: {}, prompts: {}, completions: {} },
              ...(options.instructions === undefined ? {} : { instructions: options.instructions }),
              _meta: {
                "io.modelcontextprotocol/serverInfo": {
                  name: "notes",
                  title: "Notes",
                  version: "1.0.0",
                },
              },
            },
          }),
          { headers: { "content-type": "application/json" } },
        );
      const answered = await answerOf(message, undefined);
      const listing =
        method.endsWith("/list") || method === "resources/read"
          ? { ttlMs: 0, cacheScope: "private" }
          : {};
      return respond(
        request,
        JSON.stringify({
          jsonrpc: "2.0",
          id: message["id"],
          ...("error" in answered
            ? { error: answered.error }
            : { result: { resultType: "complete", ...listing, ...answered.result } }),
        }),
        { headers: { "content-type": "application/json" } },
      );
    });

  const older = (request: HttpClientRequest.HttpClientRequest, message: Json) =>
    Effect.promise(async () => {
      if (message["method"] === undefined && message["id"] !== undefined) {
        answers.get(message["id"] as string)?.(message);
        return respond(request, null, { status: 202 });
      }
      if (message["method"] === "notifications/cancelled")
        for (const stream of streams) stream.close();
      if (message["id"] === undefined) return respond(request, null, { status: 202 });
      if (message["method"] === "initialize") sessions.opened += 1;
      const tool = tools.find(
        (found) =>
          message["method"] === "tools/call" &&
          found.definition["name"] === (message["params"] as Json)["name"],
      );
      if (tool?.ask === undefined && tool?.hang !== true) {
        const answered = await answerOf(message, undefined);
        return respond(
          request,
          JSON.stringify({ jsonrpc: "2.0", id: message["id"], ...answered }),
          { headers: { "content-type": "application/json", "mcp-session-id": "s1" } },
        );
      }
      const stream = openStream(changed);
      streams.push(stream);
      void answerOf(message, stream.write).then((answered) => {
        stream.write(event({ jsonrpc: "2.0", id: message["id"], ...answered }));
        stream.close();
      });
      return respond(request, stream.body, {
        headers: { "content-type": "text/event-stream", "mcp-session-id": "s1" },
      });
    });

  /** The HTTP+SSE transport: the stream at `url`, messages posted beside it. */
  const sseStreams = new Map<string, ReturnType<typeof openStream>>();
  const legacy = (request: HttpClientRequest.HttpClientRequest, at: URL) => {
    if (request.method === "GET" && at.pathname === url.pathname) {
      const stream = openStream(changed);
      streams.push(stream);
      const session = `sse-${sseStreams.size + 1}`;
      sseStreams.set(session, stream);
      sessions.opened += 1;
      stream.write(event(options.endpoint ?? `/messages?sessionId=${session}`, "endpoint"));
      return Effect.succeed(
        respond(request, stream.body, { headers: { "content-type": "text/event-stream" } }),
      );
    }
    if (request.method === "POST" && at.pathname === "/messages") {
      const stream = sseStreams.get(at.searchParams.get("sessionId") ?? "");
      if (stream === undefined)
        return Effect.succeed(respond(request, "No such session", { status: 404 }));
      const message = bodyOf(request);
      if (message["method"] === undefined && message["id"] !== undefined) {
        answers.get(message["id"] as string)?.(message);
        return Effect.succeed(respond(request, "Accepted", { status: 202 }));
      }
      if (message["id"] !== undefined)
        void answerOf(message, stream.write).then((answered) =>
          stream.write(event({ jsonrpc: "2.0", id: message["id"], ...answered }, "message")),
        );
      return Effect.succeed(respond(request, "Accepted", { status: 202 }));
    }
    return Effect.succeed(respond(request, "Not Found", { status: 405 }));
  };

  const http = HttpClient.make((request) =>
    Effect.suspend(() => {
      const at = new URL(request.url);
      const message = request.method === "POST" ? bodyOf(request) : {};
      received.push({
        method: request.method,
        path: `${at.pathname}${at.search}`,
        rpc:
          typeof message["method"] === "string"
            ? message["method"]
            : message["id"] !== undefined
              ? "answer"
              : undefined,
        authorization: request.headers["authorization"],
        mcpName: request.headers["mcp-name"],
        parameters: Object.fromEntries(
          Object.entries(request.headers).filter(([name]) => name.startsWith("mcp-param-")),
        ),
      });
      if (options.refuse !== undefined)
        return Effect.succeed(
          respond(request, "refused", {
            status: options.refuse.status,
            headers: (options.refuse.headers ?? {}) as Record<string, string>,
          }),
        );
      if (options.movedTo !== undefined && at.pathname === url.pathname)
        return Effect.succeed(
          respond(request, null, { status: 307, headers: { location: options.movedTo } }),
        );
      if (options.transport === "sse") return legacy(request, at);
      if (request.method === "DELETE") {
        sessions.closed += 1;
        for (const stream of streams) stream.close();
        changed();
        return Effect.succeed(respond(request, null, { status: 204 }));
      }
      if (request.method !== "POST")
        return Effect.succeed(respond(request, "No stream", { status: 405 }));
      if (request.headers["mcp-method"] !== undefined && options.transport === "2025-11-25")
        return Effect.succeed(
          respond(
            request,
            JSON.stringify({
              jsonrpc: "2.0",
              id: message["id"],
              error: { code: -32601, message: "Method not found" },
            }),
            { status: 400, headers: { "content-type": "application/json" } },
          ),
        );
      return options.transport === "2026-07-28"
        ? modern(request, message)
        : older(request, message);
    }),
  );
  return { http, received, streams, sessions, reached, ended };
};
