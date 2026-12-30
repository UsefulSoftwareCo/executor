import { Accounts, McpServer, Provider } from "apps";
import { GraphQl } from "apps/graphql";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";

export const accounts = Accounts.declare({
  user: {
    books: Provider.oauth2({
      name: "Books",
      authorizationUrl: "https://books.example/authorize",
      tokenUrl: "https://books.example/token",
      hosts: ["books.example"],
    }),
  },
});

export const Books = GraphQl.tools({
  prefix: "books",
  description: "The caller's reading list.",
  url: "https://books.example/graphql",
  http: Effect.map(accounts.user.books.mine, (account) => account.http),
  operations: { block: ["mutation_deleteBook"] },
});

export const Mcp = Layer.mergeAll(Books).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "books",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

export const app = Layer.mergeAll(Mcp);
