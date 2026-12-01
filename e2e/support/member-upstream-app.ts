export interface UpstreamSeat {
  readonly label: string;
  readonly tools: ReadonlyArray<string>;
  readonly generated?: number | undefined;
  readonly instructions?: string | undefined;
}

export const memberUpstreamPath = "/upstream";

export const memberUpstreamApp = (name: string, seats: Readonly<Record<string, UpstreamSeat>>) => [
  {
    path: "package.json",
    content: JSON.stringify({
      name,
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Access } from "apps"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"

export const access = Access.declare({ public: [${JSON.stringify(memberUpstreamPath)}] })

const seats: Record<string, { readonly label: string; readonly tools: ReadonlyArray<string>; readonly generated?: number; readonly instructions?: string }> = ${JSON.stringify(seats)}

const namesOf = (seat: { readonly tools: ReadonlyArray<string>; readonly generated?: number }) =>
  seat.generated === undefined
    ? seat.tools
    : Array.from({ length: seat.generated }, (_, index) => "tool_" + index)

const parsed = (text: string): Record<string, unknown> | undefined => {
  try {
    const value = JSON.parse(text)
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value : undefined
  } catch {
    return undefined
  }
}

const answer = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest
  const seat = seats[request.headers["x-member-key"] ?? ""]
  if (seat === undefined) return HttpServerResponse.text("A member key is required", { status: 401 })
  if (request.method === "DELETE") return HttpServerResponse.empty({ status: 204 })
  if (request.method !== "POST") return HttpServerResponse.text("No server-initiated stream", { status: 405 })
  const message = parsed(yield* request.text)
  if (message === undefined) return HttpServerResponse.text("The body is not one JSON-RPC message", { status: 400 })
  const id = message.id
  if (id === undefined) return HttpServerResponse.empty({ status: 202 })
  const params = (typeof message.params === "object" && message.params !== null ? message.params : {}) as Record<string, unknown>
  const reply = (payload: Record<string, unknown>, headers: Record<string, string> = {}) =>
    HttpServerResponse.jsonUnsafe({ jsonrpc: "2.0", id, ...payload }, { headers })
  switch (message.method) {
    case "initialize":
      return reply(
        {
          result: {
            protocolVersion: "2025-11-25",
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "member-upstream-app", version: "1.0.0" },
            ...(seat.instructions === undefined ? {} : { instructions: seat.instructions }),
          },
        },
        { "mcp-session-id": "session-" + seat.label },
      )
    case "ping":
      return reply({ result: {} })
    case "tools/list":
      return reply({
        result: {
          tools: namesOf(seat).map((tool) => ({
            name: tool,
            description: tool + " for the " + seat.label + " member",
            inputSchema: { type: "object", properties: {} },
            annotations: { readOnlyHint: true },
          })),
        },
      })
    case "tools/call": {
      const tool = String(params.name)
      if (!namesOf(seat).includes(tool))
        return reply({ error: { code: -32602, message: "Unknown tool: " + tool } })
      return reply({
        result: {
          content: [{ type: "text", text: tool + " answered the " + seat.label + " member" }],
          structuredContent: { tool, member: seat.label },
        },
      })
    }
    default:
      return reply({ error: { code: -32601, message: "Method not found: " + String(message.method) } })
  }
})

export const app = Layer.mergeAll(
  HttpRouter.add("POST", ${JSON.stringify(memberUpstreamPath)}, answer),
  HttpRouter.add("GET", ${JSON.stringify(memberUpstreamPath)}, answer),
  HttpRouter.add("DELETE", ${JSON.stringify(memberUpstreamPath)}, answer)
)
`,
  },
];
