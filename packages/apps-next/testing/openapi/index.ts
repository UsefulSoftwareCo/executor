import { McpServer } from "apps";
import { OpenApi } from "apps/openapi";
import { Config, Effect, Layer, Redacted } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClient, HttpClientRequest } from "effect/http";
import { accounts } from "./accounts.ts";
import { shopDocument } from "./document.ts";

const memberHttp = Effect.map(accounts.user.shop.mine, (account) => account.http);

const staticKeyHttp = Effect.gen(function* () {
  const key = yield* Config.Redacted("shop_key").pipe(Effect.orDie);
  const client = yield* HttpClient.HttpClient;
  return HttpClient.mapRequest(
    client,
    HttpClientRequest.setHeader("authorization", `Bearer ${Redacted.value(key)}`),
  );
});

const Shop = Layer.unwrap(
  Effect.map(Config.all([Config.String("api_url"), Config.String("http")]), ([api, http]) =>
    OpenApi.tools({
      prefix: "shop",
      description: "The shop's customers and refunds.",
      source: { document: shopDocument(api) },
      allowedOrigin: api,
      http: http === "static" ? staticKeyHttp : memberHttp,
    }),
  ),
);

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
