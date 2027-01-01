import { Clock, Effect, Option, Schema } from "effect";
import { McpSchema } from "effect/ai";
import { ElicitationResponse } from "apps/contracts";
import { NativeElicitationFailed } from "../contracts/elicitation.ts";
import type { McpBackend } from "../contracts/backend.ts";
import type { McpCallAudience } from "../contracts/mcp-apps.ts";
import type { ApprovalMode, makeExecutions } from "./executions.ts";
import type { Program } from "./execute.ts";

export const executeNative = (
  executions: Effect.Success<ReturnType<typeof makeExecutions>>,
  caller: string,
  backend: McpBackend<Error>,
  work: Program,
  approval: ApprovalMode = "ask",
  audience: McpCallAudience = "model",
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const client = yield* Effect.serviceOption(McpSchema.McpServerClient);
      const { clientCapabilities } = yield* McpSchema.McpRequestContext;
      const capability = clientCapabilities.elicitation;
      if (
        Option.isNone(client) ||
        capability === undefined ||
        (capability.form === undefined && capability.url !== undefined)
      ) {
        return yield* new NativeElicitationFailed({ reason: "unsupported" });
      }
      const reverse = yield* client.value.getClient;
      let result = yield* executions.execute(
        caller,
        backend,
        work,
        "prompt",
        approval,
        "execute",
        audience,
      );
      while (result.status === "approval-required" || result.status === "input-required") {
        const request = result;
        result = yield* Effect.gen(function* () {
          const remaining = request.expiresAt - (yield* Clock.currentTimeMillis);
          if (remaining <= 0) return yield* new NativeElicitationFailed({ reason: "expired" });
          const prompt = yield* Schema.decodeUnknownEffect(McpSchema.ElicitRequestFormParams)(
            request.elicitation,
          ).pipe(Effect.mapError(() => new NativeElicitationFailed({ reason: "transport" })));
          const response = yield* reverse.elicit(prompt).pipe(
            Effect.catchTags({
              McpReverseOperationUnsupported: () =>
                Effect.fail(new NativeElicitationFailed({ reason: "unsupported", stopped: true })),
              McpReverseOperationError: () =>
                Effect.fail(new NativeElicitationFailed({ reason: "transport" })),
            }),
            Effect.flatMap((answer) =>
              Schema.decodeUnknownEffect(ElicitationResponse)(answer).pipe(
                Effect.mapError(() => new NativeElicitationFailed({ reason: "transport" })),
              ),
            ),
            Effect.timeoutOrElse({
              duration: remaining,
              orElse: () => Effect.fail(new NativeElicitationFailed({ reason: "expired" })),
            }),
          );
          return yield* executions
            .resume(caller, backend, { requestId: request.requestId, response })
            .pipe(Effect.mapError(() => new NativeElicitationFailed({ reason: "transport" })));
        }).pipe(Effect.ensuring(executions.discard(caller, request.requestId)));
      }
      return result;
    }),
  );
