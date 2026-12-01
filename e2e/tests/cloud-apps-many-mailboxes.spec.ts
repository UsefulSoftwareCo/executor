import { layer } from "@effect/vitest";
import { Effect } from "effect";
import { scenarios } from "../test-plan.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { cloudAppsHost } from "../support/google-apps.ts";
import { manyMailboxes } from "../support/many-mailboxes.ts";

layer(HostedLive, { excludeTestServices: true })("Cloud many-mailboxes test app", (it) => {
  it.effect(scenarios.cloudAppsManyMailboxes.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        yield* manyMailboxes(yield* cloudAppsHost("cloud-apps-many-mailboxes"));
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
