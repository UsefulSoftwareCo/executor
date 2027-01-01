import { RemoteAnswer, type AppInvocation } from "@executor-js/sdk/workerd";
import { Effect, Schema } from "effect";

const SupervisorRun = Schema.UndefinedOr(RemoteAnswer);

// external: a Durable Object runs on one thread and shares its memory with the app, so a delivery is decoded and sealed in the stateless Worker and the app's object gets only the finished call.
export const supervisedCall = <E, R, E2, R2>(
  { operation }: Pick<AppInvocation["command"], "operation">,
  {
    object,
    preparingWorker,
  }: {
    readonly object: Effect.Effect<unknown, E, R>;
    readonly preparingWorker: Effect.Effect<RemoteAnswer, E2, R2>;
  },
) =>
  operation === "webhook-handle"
    ? preparingWorker
    : object.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(SupervisorRun)),
        Effect.flatMap((reply) =>
          reply === undefined
            ? Effect.annotateCurrentSpan("executor.runner.fallback", "supervisor-without-run").pipe(
                Effect.andThen(preparingWorker),
              )
            : Effect.succeed(reply),
        ),
      );
