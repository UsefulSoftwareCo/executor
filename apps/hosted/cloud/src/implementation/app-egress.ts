import { NetworkUnreachable, networkUnreachableResponse } from "@executor-js/sdk/workerd";
import { RecordedMessage } from "@executor-js/utils/recorded-message";
import { Effect, Schema } from "effect";

export class AppEgressFailed extends Schema.TaggedError<AppEgressFailed>()("AppEgressFailed", {
  stage: Schema.Literals(["send", "outbound", "share"]),
  failure: Schema.Literals(["connection_lost", "internal", "subrequest_limit", "other"]),
}) {
  override get message() {
    return this.stage === "send"
      ? `Executor's app network could not send an app's request (${this.failure}).`
      : this.stage === "share"
        ? `Executor could not count an app's YouTube request and sent it uncounted (${this.failure}).`
        : `Executor's app outbound failed while handling an app's request (${this.failure}).`;
  }
  get [RecordedMessage]() {
    return this.message;
  }
}

export const egressFailure = (stage: AppEgressFailed["stage"], error: unknown) => {
  const message = error instanceof Error ? error.message : "";
  return new AppEgressFailed({
    stage,
    failure: /^network connection lost/i.test(message)
      ? "connection_lost"
      : /^internal error/i.test(message)
        ? "internal"
        : /too many subrequests/i.test(message)
          ? "subrequest_limit"
          : "other",
  });
};

const callerCancelled = 499;

export const answerFor = <E, R>(
  caller: AbortSignal,
  fetch: () => Promise<Response>,
  report: (failure: AppEgressFailed) => Effect.Effect<void, E, R>,
) =>
  Effect.tryPromise({ try: fetch, catch: (error) => egressFailure("outbound", error) }).pipe(
    Effect.catch((failure) =>
      caller.aborted
        ? Effect.succeed(new Response(null, { status: callerCancelled }))
        : report(failure).pipe(Effect.as(networkUnreachableResponse(new NetworkUnreachable()))),
    ),
  );
