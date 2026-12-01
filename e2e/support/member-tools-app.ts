export const memberToolsApp = (url: string) => ({
  path: "index.ts",
  content: `import { Accounts, McpServer, Provider, RemoteMcp } from "apps";
import { Effect, Layer, Redacted, Schema } from "effect";
import { McpProtocol, Tool, Toolkit } from "effect/ai";
import { HttpClient, HttpClientRequest } from "effect/http";

export const accounts = Accounts.declare({
  user: { work: Provider.apiKey({ name: "Work", label: "Work key" }) },
});

const Ping = Tool.make("ping", { description: "Answers pong", success: Schema.String }).annotate(Tool.Readonly, true);
const Tools = Toolkit.make(Ping);

export const app = Layer.mergeAll(
  McpServer.toolkit(Tools).pipe(Layer.provide(Tools.toLayer({ ping: () => Effect.succeed("pong") }))),
  RemoteMcp.proxy({
    prefix: "work",
    url: ${JSON.stringify(url)},
    http: Effect.flatMap(accounts.user.work.mine, (account) =>
      Effect.map(HttpClient.HttpClient, (client) =>
        HttpClient.mapRequestEffect(client, (request) =>
          Effect.map(account.credential, (credential) =>
            HttpClientRequest.setHeader(request, "x-member-key", Redacted.value(credential.token)),
          ),
        ),
      ),
    ),
  }),
).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "member-tools",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
`,
});

export const memberToolsManifest = {
  path: "package.json",
  content: JSON.stringify({
    name: "member-tools",
    private: true,
    type: "module",
    dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
  }),
};
