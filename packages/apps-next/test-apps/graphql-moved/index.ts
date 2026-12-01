import { Accounts, McpServer, Provider } from "apps";
import { GraphQl } from "apps/graphql";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";

export const appAt = (url: string) =>
  Layer.mergeAll(
    GraphQl.tools({ prefix: "library", description: "The library's books.", url }),
  ).pipe(
    Layer.provide(
      McpServer.layerHttpRequestScoped({
        name: "graphql-moved",
        version: "1.0.0",
        path: "/mcp",
        protocols: [McpProtocol.v2026_07_28],
      }),
    ),
  );

export const accounts = Accounts.declare({
  user: {
    library: Provider.oauth2({
      name: "Library",
      authorizationUrl: "https://new.example/authorize",
      tokenUrl: "https://new.example/token",
      hosts: ["new.example"],
    }),
  },
});

export const linkedApp = Layer.mergeAll(
  GraphQl.tools({
    prefix: "shelf",
    description: "The member's own shelf.",
    url: "https://new.example/shelf",
    http: Effect.map(accounts.user.library.mine, (account) => account.http),
  }),
).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "graphql-linked",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

export const flippingApp = (accountA: unknown, accountB: unknown) => {
  let evaluations = 0;
  return Layer.mergeAll(
    GraphQl.tools({
      prefix: "flip",
      description: "A slot whose account changes between evaluations.",
      url: "https://new.example/shelf",
      http: Effect.sync(() => (evaluations++ % 2 === 0 ? accountA : accountB) as never),
    }),
  ).pipe(
    Layer.provide(
      McpServer.layerHttpRequestScoped({
        name: "graphql-flipping",
        version: "1.0.0",
        path: "/mcp",
        protocols: [McpProtocol.v2026_07_28],
      }),
    ),
  );
};
