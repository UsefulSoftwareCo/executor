import { layer } from "@effect/vitest";
import { Effect } from "effect";
import { scenarios } from "../test-plan.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { selfHostAppsHost } from "../support/google-apps.ts";
import { coffeeChats } from "../support/coffee-chats.ts";

layer(HostedLive, { excludeTestServices: true })("Self-host coffee chats test app", (it) => {
  it.effect(scenarios.selfHostAppsCoffeeChats.title, (context) =>
    withHostedCase(
      context,
      Effect.flatMap(selfHostAppsHost("self-host-apps-coffee-chats"), coffeeChats).pipe(
        Effect.provide(McpClient.layer),
      ),
    ),
  );
});
