// #region dependencies
import { Effect, Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";
import { Workflow, WorkflowEngine } from "effect/workflow";

export const Export = Workflow.make("Export", {
  payload: { userId: Schema.String },
  success: Schema.String,
  idempotencyKey: ({ userId }) => userId,
});

// A handler may not require a service by itself: name what it uses in `dependencies`.
export const StartExport = Tool.make("start_export", {
  parameters: Schema.Struct({ userId: Schema.String }),
  success: Schema.String,
  dependencies: [WorkflowEngine.WorkflowEngine],
});

export const ExportTools = Toolkit.make(StartExport).toLayer({
  start_export: ({ userId }) => Export.execute({ userId }, { discard: true }).pipe(Effect.orDie),
});
// #endregion dependencies
