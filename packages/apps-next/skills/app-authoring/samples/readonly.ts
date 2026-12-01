import { Effect, Schema } from "effect";
import { Tool } from "effect/ai";

// #region readonly
// A tool that only reads says so. Any other tool is treated as needing approval, and what
// stops it depends on the connection's mode.
export const CountItems = Tool.make("count_items", {
  description: "How many items the caller has",
  success: Schema.Struct({ items: Schema.Finite }),
}).annotate(Tool.Readonly, true);
// #endregion readonly

export const count = Effect.succeed({ items: 0 });
