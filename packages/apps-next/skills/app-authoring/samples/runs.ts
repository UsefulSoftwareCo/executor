import { Session } from "apps";
import { Effect, Exit, Option, Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";
import { Workflow, WorkflowEngine } from "effect/workflow";

export const Backfill = Workflow.make("Backfill", {
  payload: { userId: Schema.String, since: Schema.String },
  success: Schema.Finite,
  idempotencyKey: ({ userId, since }) => `${userId}:${since}`,
});

// #region runs
const Input = Schema.Struct({ since: Schema.String });
const State = Schema.Literals(["running", "completed", "failed", "cancelling", "not started"]);

export const BackfillTools = Toolkit.make(
  Tool.make("start_backfill", {
    parameters: Input,
    success: Schema.Struct({ state: State }),
    failure: Session.NoSession,
    dependencies: [WorkflowEngine.WorkflowEngine],
  }),
  Tool.make("backfill_status", {
    parameters: Input,
    success: Schema.Struct({ state: State, imported: Schema.optionalKey(Schema.Finite) }),
    failure: Session.NoSession,
    dependencies: [WorkflowEngine.WorkflowEngine],
  }).annotate(Tool.Readonly, true),
  Tool.make("cancel_backfill", {
    parameters: Input,
    success: Schema.Struct({ state: State }),
    failure: Session.NoSession,
    dependencies: [WorkflowEngine.WorkflowEngine],
  }),
);

// A run is found again from its whole payload: executionId hashes all of it, not only the key.
const runOf = (since: string) =>
  Effect.flatMap(Session.current, ({ user }) => Backfill.executionId({ userId: user.id, since }));

export const BackfillToolsLive = BackfillTools.toLayer({
  start_backfill: ({ since }) =>
    Effect.gen(function* () {
      const { user } = yield* Session.current;
      // discard: start it and answer at once; the run goes on after this call.
      yield* Backfill.execute({ userId: user.id, since }, { discard: true });
      return { state: "running" as const };
    }),
  backfill_status: ({ since }) =>
    Effect.gen(function* () {
      const result = yield* Backfill.poll(yield* runOf(since));
      if (Option.isNone(result)) return { state: "not started" as const };
      if (result.value._tag === "Suspended") return { state: "running" as const };
      return Exit.isSuccess(result.value.exit)
        ? { state: "completed" as const, imported: result.value.exit.value }
        : { state: "failed" as const };
    }),
  cancel_backfill: ({ since }) =>
    Effect.gen(function* () {
      // The interrupt takes effect on the runner's next pass, so all a cancel can say is that it
      // was asked for.
      yield* Backfill.interrupt(yield* runOf(since));
      return { state: "cancelling" as const };
    }),
});
// #endregion runs
