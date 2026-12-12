import { Schema } from "effect";

export const SetupStep = Schema.Literals(["accounts", "assistant"]);
export type SetupStep = typeof SetupStep.Type;

export const setupSteps = ["assistant", "accounts"] as const satisfies readonly [
  SetupStep,
  SetupStep,
];
