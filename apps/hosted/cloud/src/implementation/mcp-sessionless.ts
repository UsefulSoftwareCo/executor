import {
  type McpAccess,
  authenticatedMcp,
  callerSpanAttributes,
  mcpAccessRefusal,
} from "@executor-js/hosted-server";
import { Effect } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import type { McpRequestBody, McpRequestTooLarge } from "./mcp-forward.ts";
import { rootsRefusal } from "./mcp-roots-changed.ts";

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
) =>
  request.method === "POST" &&
  request.headers["mcp-session-id"] === undefined &&
  passesTransportHeaders(request) &&
  body.rootsNotice !== undefined;

export const authenticatedSessionlessMcp = <E, R>(
  readBody: Effect.Effect<McpRequestBody, McpRequestTooLarge, HttpServerRequest.HttpServerRequest>,
  forward: (access: McpAccess) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  authenticatedMcp((access, address) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const body = yield* readBody;
      const target = access.grant.target;
      const error =
        body.rootsNotice !== undefined &&
        target.kind === "mcp" &&
        missingRootsSession(request, body) &&
        mcpAccessRefusal(access, address) === undefined
          ? rootsRefusal(
              body.rootsNotice,
              request.headers["mcp-protocol-version"],
              request.headers["mcp-method"],
              target.mode,
            )
          : undefined;
      if (error === undefined) {
        if (body.attributes["rpc.method"] === "notifications/roots/list_changed")
          yield* Effect.annotateCurrentSpan(
            "executor.mcp.roots_forwarded",
            body.rootsNotice === undefined
              ? "message"
              : !passesTransportHeaders(request)
                ? "headers"
                : mcpAccessRefusal(access, address) !== undefined || target.kind !== "mcp"
                  ? "access"
                  : "metadata",
          );
        return yield* forward(access);
      }

      yield* Effect.annotateCurrentSpan({
        ...callerSpanAttributes(access.access.organization, access.userId),
        ...body.attributes,
        "executor.mcp.refused": "missing-session",
      });
      return HttpServerResponse.jsonUnsafe({ jsonrpc: "2.0", id: null, error }, { status: 400 });
    }),
  );
