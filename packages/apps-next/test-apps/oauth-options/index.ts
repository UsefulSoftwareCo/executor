import { Accounts, Provider } from "apps";
import { Effect, Layer, Redacted, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { HttpClient } from "effect/http";

const issuer = "https://oauth-options.invalid";

export const accounts = Accounts.declare({
  user: {
    service: Provider.oauth2({
      name: "JSON token service",
      discover: issuer,
      scopes: ["read"],
      tokenRequestFormat: "json",
      hosts: [new URL(issuer).host],
    }),
  },
});

const Token = Tool.make("token", {
  description: "Whether the member's linked account gives this app a token",
  success: Schema.Struct({ linked: Schema.Boolean, length: Schema.Finite }),
  dependencies: [HttpClient.HttpClient],
}).annotate(Tool.Readonly, true);
const Tools = Toolkit.make(Token);

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(
    Tools.toLayer({
      token: () =>
        Effect.flatMap(accounts.user.service.mine, (account) =>
          Effect.map(account.credential, (credential) => ({
            linked: true,
            length: Redacted.value(credential.token).length,
          })),
        ).pipe(Effect.orDie),
    }),
  ),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "oauth-options",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
