import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { ToolCompleted, ToolPending } from "@executor-js/sdk/contracts";
import { Effect, Schema } from "effect";
import { observeTool } from "../src/implementation/product-analytics.ts";
import declarations from "./product-analytics.verifies.ts";

tests(declarations, {
  "records-completions-without-starts": property(
    { completed: ToolCompleted, pending: ToolPending, resumed: Schema.Boolean },
    ({ completed, pending, resumed }) =>
      Effect.gen(function* () {
        const events: Array<object> = [];
        const record = (event: string, properties: object) =>
          Effect.sync(() => void events.push({ event, ...properties }));
        const failure = Effect.fail({ _tag: "ToolFailed" });

        yield* observeTool(record, resumed, Effect.succeed(completed));
        yield* observeTool(record, resumed, failure).pipe(Effect.exit);
        yield* observeTool(record, resumed, Effect.succeed(pending));

        expect(events).toEqual([
          expect.objectContaining({
            event: "tool_execution_completed",
            resumed,
            ok: completed.toolError !== true,
          }),
          expect.objectContaining({
            event: "tool_execution_completed",
            resumed,
            ok: false,
            error_type: "ToolFailed",
          }),
          expect.objectContaining({ event: "tool_approval_requested", resumed }),
        ]);
      }),
  ),
});
