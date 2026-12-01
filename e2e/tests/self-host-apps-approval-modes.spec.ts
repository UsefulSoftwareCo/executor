import { expect, layer } from "@effect/vitest";
import { Effect } from "effect";
import { scenarios } from "../test-plan.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { selfHostAppsHost } from "../support/google-apps.ts";
import { approvalModes } from "../support/approval-modes.ts";

layer(HostedLive, { excludeTestServices: true })("Self-host approval modes", (it) => {
  it.effect(
    scenarios.selfHostAppsApprovalModes.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const cells = yield* approvalModes(
            yield* selfHostAppsHost("self-host-apps-approval-modes"),
          );
          expect(cells).toHaveLength(9 * 8);
          expect(cells.filter((cell) => cell.outcome.includes("answers status"))).toEqual([]);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );
});
