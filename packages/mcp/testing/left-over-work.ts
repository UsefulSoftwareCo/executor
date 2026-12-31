import type { ApprovalRequestId, OwnerId, ToolName } from "@executor-js/sdk/core";
import { Deferred, Effect, Fiber } from "effect";
import { accounts, notesSession, version } from "./notes-session.ts";

const turn = Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

const answeredWithin = (turns: number, fiber: Fiber.Fiber<unknown, unknown>) =>
  Effect.gen(function* () {
    for (let left = turns; left > 0 && fiber.pollUnsafe() === undefined; left -= 1) yield* turn;
    return fiber.pollUnsafe() !== undefined;
  });

export const answersWhileCallsLeaveWork = (reads: number, tool: "call" | "execute") =>
  Effect.gen(function* () {
    const finish = yield* Deferred.make<void>();
    const left = { working: 0 };
    const { call } = yield* notesSession(
      {
        callTool: ({ app, tool, input }) =>
          Effect.gen(function* () {
            left.working += 1;
            yield* Effect.addFinalizer(() =>
              Effect.andThen(
                Deferred.await(finish),
                Effect.sync(() => (left.working -= 1)),
              ),
            );
            if (tool === "read") return { status: "completed", value: "read" } as const;
            return {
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
            } as const;
          }) as never,
        resumeInvocation: () => Effect.succeed({ status: "completed", value: "saved" }),
      },
      "model",
    );
    const asking = yield* Effect.forkChild(
      tool === "call"
        ? call("call", { calls: { path: "tools.notes.save", input: {} } })
        : call("execute", {
            code: `for (let i = 0; i < ${reads}; i++) await tools.notes.read({}); return await tools.notes.save({});`,
          }),
    );
    const askedFirst = yield* answeredWithin(500, asking);
    const working = left.working;
    if (!askedFirst) yield* Deferred.succeed(finish, undefined);
    const asked = yield* Fiber.join(asking);
    const requestId = /"requestId":\s*"([^"]+)"/.exec(asked)?.[1];
    const resuming = yield* Effect.forkChild(
      call("resume", { requestId, response: { action: "accept" } }),
    );
    const resumedFirst = yield* answeredWithin(500, resuming);
    yield* Deferred.succeed(finish, undefined);
    const resumed = yield* Fiber.join(resuming);
    return {
      askedFirst,
      working,
      asksApproval: asked.includes("approval-required"),
      resumedFirst,
      saved: resumed.includes("saved"),
    };
  }).pipe(Effect.scoped);
