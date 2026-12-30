import { McpServer } from "apps";
import { OpenApi } from "apps/openapi";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { accounts } from "./accounts.ts";

export const Shop = OpenApi.tools({
  prefix: "shop",
  description: "The shop's customers and refunds.",
  source: { url: "https://docs.shop.example.test/openapi.json" },
  allowedOrigin: "https://api.shop.example.test",
  http: Effect.map(accounts.user.shop.mine, (account) => account.http),
});

export const Mcp = Shop.pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "shop-tools",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

export const app = Layer.mergeAll(Mcp);
