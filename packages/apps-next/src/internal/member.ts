import { Context } from "effect";

export const RunMember = Context.Reference<string | null>("apps/internal/RunMember", {
  defaultValue: () => null,
});
