import { expect, it } from "@effect/vitest";
import { McpServer } from "apps";
import { OpenApi } from "apps/openapi";
import * as Testing from "apps/testing";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { accounts } from "./accounts.ts";

const documentUrl = "https://docs.shop.example.test/openapi.json";
const document = {
  openapi: "3.1.0",
  info: { title: "Shop", version: "1.0.0" },
  servers: [{ url: "https://api.shop.example.test/v1" }],
  paths: {
    "/customers": {
      get: { operationId: "GetCustomers", responses: { "200": { description: "Customers" } } },
    },
  },
};

const http = HttpClient.make((request) =>
  Effect.sync(() =>
    HttpClientResponse.fromWeb(
      request,
      request.url === documentUrl ? Response.json(document) : Response.json({ ok: true }),
    ),
  ),
);

const served = (shopHttp: OpenApi.Options<HttpClient.HttpClient>["http"]) =>
  OpenApi.tools({
    prefix: "shop",
    description: "The shop's customers.",
    source: { url: documentUrl },
    allowedOrigin: "https://api.shop.example.test",
    http: shopHttp,
  }).pipe(
    Layer.provide(
      McpServer.layerHttpRequestScoped({
        name: "shop-tools",
        version: "1.0.0",
        path: "/mcp",
        protocols: [McpProtocol.v2026_07_28],
      }),
    ),
  );

const named = (test: Testing.TestApp) =>
  Effect.map(test.listTools({ as: "ada" }), (tools) => tools.map((tool) => tool.name).toSorted());

it.effect(
  "an OpenAPI part's tools are not listed while the member has not linked the account its calls use, and connect is; once linked, they are",
  () =>
    Effect.gen(function* () {
      const app = served(Effect.map(accounts.user.shop.mine, (account) => account.http));
      const unlinked = yield* Testing.make(app, { http, print: "none" });
      expect(yield* named(unlinked)).toEqual(["connect"]);
      const linked = yield* Testing.make(app, {
        http,
        tokens: { "shop:ada": "t-ada" },
        print: "none",
      });
      expect(yield* named(linked)).toEqual(["shop.GetCustomers"]);
    }),
);

it.effect(
  "a client the author composed from the account is still known by its account, so its tools wait for the link",
  () =>
    Effect.gen(function* () {
      const app = served(
        Effect.map(accounts.user.shop.mine, (account) =>
          account.http.pipe(HttpClient.mapRequest(HttpClientRequest.setHeader("x-shop", "1"))),
        ),
      );
      expect(yield* named(yield* Testing.make(app, { http, print: "none" }))).toEqual(["connect"]);
    }),
);
