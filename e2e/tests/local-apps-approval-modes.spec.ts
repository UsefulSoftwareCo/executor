import { expect, layer } from "@effect/vitest";
import { Effect } from "effect";
import { scenarios } from "../test-plan.ts";
import { TestLive, withCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { localAppsHost } from "../support/google-apps.ts";
import { approvalModes } from "../support/approval-modes.ts";

layer(TestLive, { excludeTestServices: true })("Local approval modes", (it) => {
  it.effect(
    scenarios.localAppsApprovalModes.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const cells = yield* approvalModes(yield* localAppsHost("local-apps-approval-modes"));
          expect(cells).toHaveLength(9 * 8);
          expect(cells.filter((cell) => cell.outcome.includes("answers status"))).toEqual([]);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );
});
