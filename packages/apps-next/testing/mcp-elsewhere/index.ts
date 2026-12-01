/**
 * A fixture: an MCP server mounted at /tools, where Executor does not read it, beside a route that
 * counts each time it runs, so a describe that ran it would show.
 */
import { McpServer } from "apps";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, Tool, Toolkit } from "effect/ai";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { KeyValueStore } from "effect/persistence";

const Ping = Tool.make("ping", { success: Schema.String }).annotate(Tool.Readonly, true);
const Tools = Toolkit.make(Ping);

const Mcp = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer({ ping: () => Effect.succeed("pong") })),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "elsewhere",
      version: "1.0.0",
      path: "/tools",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

const Counted = HttpRouter.add(
  "POST",
  "/counted",
  Effect.gen(function* () {
    const kv = yield* KeyValueStore.KeyValueStore;
    const runs = Number((yield* kv.get("runs")) ?? "0") + 1;
    yield* kv.set("runs", String(runs));
    return HttpServerResponse.text(String(runs));
  }).pipe(Effect.orDie),
);

export const app = Layer.mergeAll(Mcp, Counted);
