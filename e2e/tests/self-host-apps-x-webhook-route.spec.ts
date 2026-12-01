import { layer } from "@effect/vitest";
import { Effect } from "effect";
import { scenarios } from "../test-plan.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { hostedXWebhookRoute } from "../support/x-webhook-route.ts";

layer(HostedLive, { excludeTestServices: true })("Self-host X webhook route", (it) => {
  it.effect(
    scenarios.selfHostAppsWebhookRoute.title,
    (context) =>
      withHostedCase(
        context,
        hostedXWebhookRoute("self-host").pipe(Effect.provide(McpClient.layer)),
      ),
    600_000,
  );
});
