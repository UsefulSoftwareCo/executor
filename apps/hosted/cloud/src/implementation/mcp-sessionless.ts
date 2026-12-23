import {
  type McpAccess,
  authenticatedMcp,
  callerSpanAttributes,
  mcpAccessRefusal,
} from "@executor-js/hosted-server";
import { Effect, Option, Schema } from "effect";
import { McpSchema } from "effect/ai";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import type { McpRequestBody } from "./mcp-forward.ts";
import { mcpRequestAttributes } from "./mcp-request-method.ts";

const rootsChanged = Schema.is(
  Schema.Struct({
    jsonrpc: Schema.Literal("2.0"),
    method: Schema.Literal("notifications/roots/list_changed"),
    id: Schema.optional(Schema.Never),
    params: Schema.optional(
      Schema.Struct({
        _meta: Schema.optional(
          Schema.Struct({
            "io.modelcontextprotocol/protocolVersion": Schema.optional(Schema.Never),
          }),
        ),
      }),
    ),
  }),
);

const mediaTypes = (header: string | undefined) =>
  (header ?? "")
    .split(",")
    .filter((value) => !/;\s*q=/iu.test(value))
    .map((value) => value.split(";")[0]?.trim().toLowerCase());

const passesTransportHeaders = (request: HttpServerRequest.HttpServerRequest) => {
  const accepted = mediaTypes(request.headers.accept);
  return (
    mediaTypes(request.headers["content-type"])[0] === "application/json" &&
    accepted.includes("application/json") &&
    accepted.includes("text/event-stream")
  );
};

export const missingRootsSession = (
  request: HttpServerRequest.HttpServerRequest,
  body: McpRequestBody,
) => {
  const version = request.headers["mcp-protocol-version"];
  return (
    request.method === "POST" &&
    request.headers["mcp-session-id"] === undefined &&
    passesTransportHeaders(request) &&
    (version === undefined ||
      version === "2025-11-25" ||
      version === "2025-06-18" ||
      version === "2025-03-26") &&
    Option.exists(body.message, rootsChanged)
  );
};

export const authenticatedSessionlessMcp = <E, R>(
  readBody: Effect.Effect<McpRequestBody, never, HttpServerRequest.HttpServerRequest>,
  forward: (access: McpAccess) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  authenticatedMcp((access, address) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const body = yield* readBody;
      if (
        !missingRootsSession(request, body) ||
        (request.headers["mcp-protocol-version"] === "2025-03-26" &&
          access.grant.target.kind === "mcp" &&
          access.grant.target.mode === "native") ||
        mcpAccessRefusal(access, address) !== undefined
      )
        return yield* forward(access);

      yield* Effect.annotateCurrentSpan({
        ...callerSpanAttributes(access.access.organization, access.userId),
        ...mcpRequestAttributes(body.message),
        "executor.mcp.refused": "missing-session",
      });
      return HttpServerResponse.jsonUnsafe(
        {
          jsonrpc: "2.0",
          id: null,
          error: new McpSchema.InvalidRequest({
            message: "MCP-Session-Id header is required; send initialize to start a session",
          }),
        },
        { status: 400 },
      );
    }),
  );
