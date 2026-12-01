import { layer } from "@effect/vitest";
import { Effect } from "effect";
import { scenarios } from "../test-plan.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { hostedPullRequests } from "../support/pull-requests.ts";

layer(HostedLive, { excludeTestServices: true })("Cloud webhook subscriptions", (it) => {
  it.effect(
    scenarios.cloudAppsWebhookSubscriptions.title,
    (context) =>
      withHostedCase(context, hostedPullRequests("cloud").pipe(Effect.provide(McpClient.layer))),
    600_000,
  );
});
