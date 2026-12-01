/**
 * A fixture: an app that reads a secret while its Layer is built, so it cannot
 * start until the secret is set. It also has a scheduled job and a tool.
 */
import { Config, Cron, Effect, Layer, Redacted, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { ClusterCron } from "effect/cluster";
import { HttpRouter, HttpServerResponse } from "effect/http";

const Ping = Tool.make("ping", { success: Schema.String });
const Tools = Toolkit.make(Ping);

export const app = Layer.unwrap(
  Effect.gen(function* () {
    const secret = yield* Config.Redacted("STRIPE_SECRET");
    const length = Redacted.value(secret).length;
    return Layer.mergeAll(
      HttpRouter.add(
        "GET",
        "/hello",
        Effect.succeed(HttpServerResponse.text(`ready, secret of ${length} characters`)),
      ),
      McpServer.toolkit(Tools).pipe(
        Layer.provide(Tools.toLayer({ ping: () => Effect.succeed("pong") })),
        Layer.provide(
          McpServer.layerHttpRequestScoped({
            name: "needs-setup",
            version: "1.0.0",
            path: "/mcp",
            protocols: [McpProtocol.v2026_07_28],
          }),
        ),
      ),
      ClusterCron.make({
        name: "nightly",
        cron: Cron.parseUnsafe("0 0 3 * * *", "UTC"),
        execute: Effect.void,
        calculateNextRunFromPrevious: true,
      }),
    );
  }),
);
