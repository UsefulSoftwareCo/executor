// #region openapi
import { McpServer } from "apps";
import { OpenApi } from "apps/openapi";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { accounts } from "./accounts.ts";

const Stripe = OpenApi.tools({
  prefix: "stripe",
  description: "Stripe customers, charges and refunds.",
  source: { url: "https://raw.githubusercontent.com/stripe/openapi/master/openapi/spec3.json" },
  allowedOrigin: "https://api.stripe.com",
  http: Effect.map(accounts.app.stripe, (account) => account.http),
  operations: { allow: ["GetCustomers", "GetCharges", "PostRefunds"] },
});

export const app = Layer.mergeAll(Stripe).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "stripe-tools",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
// #endregion openapi
