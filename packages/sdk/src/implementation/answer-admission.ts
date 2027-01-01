import { Context, type Effect } from "effect";

export const AnswerAdmission = Context.Reference<
  ((bytes: number) => Effect.Effect<void>) | undefined
>("@executor-js/sdk/AnswerAdmission", { defaultValue: () => undefined });
