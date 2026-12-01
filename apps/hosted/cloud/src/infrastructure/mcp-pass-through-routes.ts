import { HostedExecutor } from "@executor-js/hosted-server";
import { GroupDatabase } from "@executor-js/hosted-server/groups";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { cloudMcpPassThrough } from "./mcp-pass-through-apps.ts";

const passThrough = Effect.gen(function* () {
  const response = yield* cloudMcpPassThrough({
    sdk: yield* HostedExecutor,
    sql: yield* GroupDatabase,
  });
  return response ?? HttpServerResponse.empty({ status: 404 });
});

export const appsMcpPassThroughRoutes = <ROut, E, RIn>(product: Layer.Layer<ROut, E, RIn>) =>
  Layer.mergeAll(
    HttpRouter.add("*", "/mcp/apps/:slug", passThrough),
    HttpRouter.add("*", "/org/:organization/mcp/apps/:slug", passThrough),
    HttpRouter.add("GET", "/.well-known/oauth-protected-resource/mcp/apps/:slug", passThrough),
  ).pipe(HttpRouter.provideRequest(product));
