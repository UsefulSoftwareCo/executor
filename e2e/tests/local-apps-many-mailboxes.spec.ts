import { layer } from "@effect/vitest";
import { Effect } from "effect";
import { scenarios } from "../test-plan.ts";
import { TestLive, withCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { localAppsHost } from "../support/google-apps.ts";
import { manyMailboxes } from "../support/many-mailboxes.ts";

layer(TestLive, { excludeTestServices: true })("Local many-mailboxes test app", (it) => {
  it.effect(scenarios.localAppsManyMailboxes.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        yield* manyMailboxes(yield* localAppsHost("local-apps-many-mailboxes"));
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
