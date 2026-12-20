// #region graphql
import { McpServer } from "apps";
import { GraphQl } from "apps/graphql";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { accounts } from "./accounts.ts";

export const Linear = GraphQl.tools({
  prefix: "linear",
  description: "Linear issues, projects and teams.",
  url: "https://api.linear.app/graphql",
  http: Effect.map(accounts.user.linear.mine, (account) => account.http),
  operations: { block: ["mutation_deleteIssue"] },
});

export const app = Layer.mergeAll(Linear).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "linear-tools",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
// #endregion graphql
