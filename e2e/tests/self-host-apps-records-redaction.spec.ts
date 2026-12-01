import { layer } from "@effect/vitest";
import { scenarios } from "../test-plan.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { hostedRedaction } from "../support/records-redaction-proof.ts";
import { Effect } from "effect";

layer(HostedLive, { excludeTestServices: true })("Self-host records redaction", (it) => {
  it.effect(
    scenarios.selfHostAppsRecordsRedactCredentials.title,
    (context) =>
      withHostedCase(context, Effect.asVoid(hostedRedaction).pipe(Effect.provide(McpClient.layer))),
    300_000,
  );
});
