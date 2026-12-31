import type { ApprovalRequestId } from "@executor-js/sdk/core";
import { makeControlledClock } from "@executor-js/lab";
import { Clock, Deferred, Effect, Exit, Scope } from "effect";
import { approvalFor } from "./approved-result.ts";
import { notesSession } from "./notes-session.ts";

export const programsWithApprovals = (approvalMillis: number) =>
  Effect.gen(function* () {
    const { clock, advance, pending } = yield* makeControlledClock(Date.UTC(2026, 11, 24));
    const onClock = Effect.provideService(Clock.Clock, clock);
    const slow = {
      started: yield* Deferred.make<void>(),
      finish: yield* Deferred.make<void>(),
    };
    const requestIds: string[] = [];
    const memory = yield* Effect.acquireRelease(Scope.make(), (scope) =>
      Effect.andThen(Deferred.succeed(slow.finish, undefined), Scope.close(scope, Exit.void)),
    );
    const session = yield* notesSession(
      {
        callTool: ({ app, tool, input }) =>
          Effect.gen(function* () {
            if (tool === "read") return { status: "completed", value: "read" };
            if (tool === "slow") {
              yield* Deferred.succeed(slow.started, undefined);
              yield* Effect.uninterruptible(Deferred.await(slow.finish));
              return { status: "completed", value: "slow" };
            }
            const requestId = `apr_${crypto.randomUUID()}` as ApprovalRequestId;
            requestIds.push(requestId);
            return {
              ...approvalFor(app, input),
              requestId,
              expiresAt: (yield* Clock.currentTimeMillis) + approvalMillis,
            };
          }),
        resumeInvocation: () => Effect.succeed({ status: "completed", value: "saved" }),
      },
      "model",
    ).pipe(onClock, Scope.provide(memory));
    return {
      slow,
      requestIds,
      run: (code: string) => onClock(session.call("execute", { code })),
      approve: (requestId: string | undefined) =>
        Effect.map(
          onClock(session.call("resume", { requestId, response: { action: "accept" } })),
          (answer) => /"(?:reason|value)":\s*"([^"]+)"/.exec(answer)?.[1],
        ),
      programs: Effect.sync(session.programs),
      timers: Effect.map(pending, (sleeps) => sleeps.length),
      advance,
    };
  });
