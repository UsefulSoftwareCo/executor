/** A fixture: a route at /mcp that refuses every request, so MCP's handshake fails there. */
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

export const app = HttpRouter.add(
  "POST",
  "/mcp",
  Effect.succeed(HttpServerResponse.text("not today", { status: 400 })),
);
