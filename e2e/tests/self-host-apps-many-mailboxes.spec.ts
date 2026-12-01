import { layer } from "@effect/vitest";
import { Effect } from "effect";
import { scenarios } from "../test-plan.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { selfHostAppsHost } from "../support/google-apps.ts";
import { manyMailboxes } from "../support/many-mailboxes.ts";

layer(HostedLive, { excludeTestServices: true })("Self-host many-mailboxes test app", (it) => {
  it.effect(scenarios.selfHostAppsManyMailboxes.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        yield* manyMailboxes(yield* selfHostAppsHost("self-host-apps-many-mailboxes"));
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
