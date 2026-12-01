export const recheckSource = (issuer: string) => `
import { Accounts, Provider } from "apps"
import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"

const Key = Provider.apiKey({
  name: "Recheck key service",
  label: "API key",
  hosts: [${JSON.stringify(new URL(issuer).host)}],
  check: (account) =>
    Effect.sleep("2 seconds").pipe(
      Effect.andThen(account.http.get(${JSON.stringify(issuer)} + "/heard?hook=check&name=" + account.name + "&cause=" + (account.id ?? ""))),
      Effect.flatMap(Provider.checkStatus),
      Effect.as({ externalId: account.id ?? "" }),
    ),
})

export const accounts = Accounts.declare({
  user: { mail: Provider.many(Key), single: Key }
})

const Ping = Tool.make("ping", { success: Schema.String })
const Tools = Toolkit.make(Ping)

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer(Effect.succeed({ ping: () => Effect.succeed("pong") }))),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: "recheck-probe",
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)
`;

export const recheckManifest = {
  path: "package.json",
  content: JSON.stringify({
    name: "recheck-probe",
    private: true,
    type: "module",
    dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
  }),
};
