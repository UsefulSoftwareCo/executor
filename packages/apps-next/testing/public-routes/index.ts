/**
 * A fixture: public paths that the router matches more loosely than the host compares them. Each
 * private route below is registered in a different case from the public pattern that admits its
 * request at the host, through each way an app registers routes: `HttpRouter.add`, an `HttpApi`
 * group, the MCP server, a prefixed router, and a wildcard under a prefix as static files are.
 */
import { Access } from "apps";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { HttpApi, HttpApiBuilder, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";

export const access = Access.declare({
  public: ["/open/*", "/hooks/in", "/api/*", "/MCP", "/p/*", "/assets/*", "/files/*"],
});

const text = (body: string) => Effect.succeed(HttpServerResponse.text(body));

const Secret = HttpApiEndpoint.get("secret", "/API/secret", { success: Schema.String });
class Group extends HttpApiGroup.make("group").add(Secret) {}
class Api extends HttpApi.make("api").add(Group) {}
const ApiLive = HttpApiBuilder.layer(Api).pipe(
  Layer.provide(
    HttpApiBuilder.group(Api, "group", (handlers) =>
      handlers.handle("secret", () => Effect.succeed("api secret")),
    ),
  ),
);

const Ping = Tool.make("ping", { success: Schema.String }).annotate(Tool.Readonly, true);
const Tools = Toolkit.make(Ping);
const Mcp = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer({ ping: () => Effect.succeed("pong") })),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "public-routes",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

const Prefixed = HttpRouter.use((router) =>
  Effect.gen(function* () {
    yield* router.prefixed("/P").add("GET", "/admin", text("prefixed admin"));
    yield* router.prefixed("/ASSETS").add("GET", "/*", text("private asset"));
    yield* router.prefixed("/files").add("GET", "/*", text("public file"));
  }),
);

export const app = Layer.mergeAll(
  HttpRouter.add("GET", "/OPEN/admin", text("admin")),
  HttpRouter.add("GET", "/open/page", text("page")),
  HttpRouter.add("POST", "/hooks/in", text("hook")),
  ApiLive,
  Mcp,
  Prefixed,
);
