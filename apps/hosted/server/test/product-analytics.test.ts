import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { CurrentActor } from "@executor-js/sdk/contracts";
import { Effect } from "effect";
import {
  CurrentUsage,
  observeProductOperation,
  ProductAnalytics,
} from "../src/contracts/product-analytics.ts";
import { observeTool } from "../src/implementation/product-analytics.ts";
import declarations from "./product-analytics.verifies.ts";

tests(declarations, {
  "records-completions-without-starts": property({}, () =>
    Effect.gen(function* () {
      const events: Array<string> = [];
      const analytics = {
        enabled: true,
        capture: ({ event }: { readonly event: string }) => events.push(event),
        submitFeedback: () => Effect.void,
      } as typeof ProductAnalytics.Service;
      const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(
          Effect.provideService(ProductAnalytics, analytics),
          Effect.provideService(CurrentActor, "user"),
          Effect.provideService(CurrentUsage, { source: "api" }),
        );
      yield* provide(
        observeProductOperation({ area: "test", operation: "read" }, Effect.succeed(1)),
      );
      yield* provide(
        observeTool(
          { app_id: "app", tool_name: "tool" },
          Effect.succeed({ status: "completed", value: {} }),
        ),
      );
      expect(events).toEqual(["product_operation_completed", "tool_execution_completed"]);
    }),
  ),
});
