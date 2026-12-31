import type { ApprovalRequestId, OwnerId, ToolName } from "@executor-js/sdk/core";
import { Effect } from "effect";
import type { McpBackend } from "../src/contracts/backend.ts";
import type { ResultLimits } from "../src/contracts/execute.ts";
import { runningCalls, unfinishedResultBytes } from "../src/implementation/executions.ts";
import { accounts, notesSession, version } from "./notes-session.ts";

type Asked = Parameters<McpBackend<Error>["callTool"]>[0];
export const approvalFor = (app: Asked["app"], input: Asked["input"]) =>
  ({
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
  }) as const;

export const approvedResultInProgram = (value: string, approval: "automatic" | "model") =>
  Effect.gen(function* () {
    const seen = { calls: 0, held: 0 };
    const { call } = yield* notesSession(
      {
        callTool: ({ app, tool, input }) =>
          Effect.sync(() => {
            if (tool === "read") {
              seen.held = unfinishedResultBytes();
              return { status: "completed", value: "read" };
            }
            return approvalFor(app, input);
          }),
        resumeInvocation: () =>
          Effect.sync(() => {
            seen.calls = runningCalls();
            return { status: "completed", value };
          }),
      },
      approval,
      { results: { singleBytes: 1e9, memoryBytes: 1e9, copiesWhileAnswering: 1 } },
    );
    const answer = yield* call("execute", {
      code: "const saved = await tools.notes.save({}); await tools.notes.read({}); return saved.length;",
    });
    const requestId = /"requestId":\s*"([^"]+)"/.exec(answer);
    const resumed =
      approval === "automatic"
        ? answer
        : yield* call("resume", { requestId: requestId?.[1], response: { action: "accept" } });
    return { ...seen, answer: resumed, left: unfinishedResultBytes(), calling: runningCalls() };
  }).pipe(Effect.scoped);

export const automaticallyApprovedResult = (value: string, results: ResultLimits) =>
  Effect.gen(function* () {
    const { call } = yield* notesSession(
      {
        callTool: ({ app, input }) => Effect.succeed(approvalFor(app, input)),
        resumeInvocation: () => Effect.succeed({ status: "completed", value }),
      },
      "automatic",
      { results },
    );
    return yield* call("call", { calls: { path: "tools.notes.save", input: {} } });
  }).pipe(Effect.scoped);
