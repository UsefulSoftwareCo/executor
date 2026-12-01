import { layer } from "@effect/vitest";
import { Effect } from "effect";
import { scenarios } from "../test-plan.ts";
import { TestLive, withCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { localAppsHost } from "../support/google-apps.ts";
import { coffeeChats } from "../support/coffee-chats.ts";

layer(TestLive, { excludeTestServices: true })("Local coffee chats test app", (it) => {
  it.effect(scenarios.localAppsCoffeeChats.title, (context) =>
    withCase(
      context,
      Effect.flatMap(localAppsHost("local-apps-coffee-chats"), coffeeChats).pipe(
        Effect.provide(McpClient.layer),
      ),
    ),
  );
});
