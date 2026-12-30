import { Accounts, Provider } from "apps";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { HttpClientResponse } from "effect/http";

// #region check
const Me = Schema.Struct({ id: Schema.String, name: Schema.String, email: Schema.String });

export const Notes = Provider.apiKey({
  name: "Notes",
  label: "API key",
  hosts: ["api.notes.example"],
  check: (account) =>
    account.http.get("https://api.notes.example/v1/me").pipe(
      // A reply other than 2xx fails the check with the kind its status means.
      Effect.flatMap(Provider.checkStatus),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(Me)),
      Effect.flatMap((me) =>
        me.email.endsWith("@example.com")
          ? Effect.succeed({ externalId: me.id, displayName: me.name, email: me.email })
          : Provider.fail("forbidden", "This key belongs to an account outside example.com."),
      ),
    ),
});
// #endregion check

export const accounts = Accounts.declare({ user: { notes: Notes } });

const Ping = Tool.make("ping", { success: Schema.String });
const Tools = Toolkit.make(Ping);
export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer({ ping: () => Effect.succeed("pong") })),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "notes",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
