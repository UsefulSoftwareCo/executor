import type { ApprovalRequestId, OwnerId, ToolName } from "@executor-js/sdk/core";
import { Effect } from "effect";
import type { ResultLimits } from "../src/contracts/execute.ts";
import { accounts, notesSession, version } from "./notes-session.ts";

export const automaticallyApprovedResult = (value: string, results: ResultLimits) =>
  Effect.gen(function* () {
    const { call } = yield* notesSession(
      {
        callTool: ({ app, input }) =>
          Effect.succeed({
            status: "approval-required",
            requestId: "apr_1" as ApprovalRequestId,
            invocation: {
              app,
              owner: "owner" as OwnerId,
              version,
              tool: "save" as ToolName,
              kind: "mutation",
              input: input ?? null,
              accounts,
            },
            elicitation: {
              mode: "form",
              message: "Allow save?",
              requestedSchema: { type: "object", properties: {} },
            },
            expiresAt: Date.UTC(2100, 0, 1),
          }),
        resumeInvocation: () => Effect.succeed({ status: "completed", value }),
      },
      "automatic",
      { results },
    );
    return yield* call("call", { calls: { path: "tools.notes.save", input: {} } });
  }).pipe(Effect.scoped);
