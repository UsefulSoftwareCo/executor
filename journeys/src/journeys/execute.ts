import type { Journey } from "../contracts/journey.ts";

export const chainedMcp = {
  id: "execute.chained-mcp",
  feature: "tools.execute",
  surface: "mcp",
  title: "A program passes one tool's result into the next and returns its value",
  instance: "local",
  proves: ["tools.execute/chained-calls"],
  checkpoints: [],
} as const satisfies Journey;

export const chainedCli = {
  id: "execute.chained-cli",
  feature: "tools.execute",
  surface: "cli",
  title: "executor execute passes one tool's result into the next and prints its value",
  instance: "local",
  proves: ["tools.execute/chained-calls"],
  checkpoints: [],
} as const satisfies Journey;

export const dataKeysMcp = {
  id: "execute.data-keys-mcp",
  feature: "tools.execute",
  surface: "mcp",
  title: "A program reads and writes data whose keys are constructor, prototype and __proto__",
  instance: "local",
  proves: ["tools.execute/any-data-key"],
  checkpoints: [],
} as const satisfies Journey;

export const dataKeysCli = {
  id: "execute.data-keys-cli",
  feature: "tools.execute",
  surface: "cli",
  title: "executor execute prints data whose keys are constructor, prototype and __proto__",
  instance: "local",
  proves: ["tools.execute/any-data-key"],
  checkpoints: [],
} as const satisfies Journey;

export const errorMcp = {
  id: "execute.error-mcp",
  feature: "tools.execute",
  surface: "mcp",
  title: "A program that throws returns the error and keeps what it already did",
  instance: "local",
  proves: ["tools.execute/program-error"],
  checkpoints: [],
} as const satisfies Journey;

export const errorCli = {
  id: "execute.error-cli",
  feature: "tools.execute",
  surface: "cli",
  title: "executor execute of a program that throws prints the error and keeps what it did",
  instance: "local",
  proves: ["tools.execute/program-error"],
  checkpoints: [],
} as const satisfies Journey;

export const pauseMcp = {
  id: "execute.pause-mcp",
  feature: "tools.execute",
  surface: "mcp",
  title: "A program pauses at a call that needs approval and resumes from it",
  instance: "local",
  proves: ["tools.execute/pauses-for-approval"],
  checkpoints: [],
} as const satisfies Journey;

export const pauseCli = {
  id: "execute.pause-cli",
  feature: "tools.execute",
  surface: "cli",
  title: "executor execute pauses at a call that needs approval and resume continues it",
  instance: "local",
  proves: ["tools.execute/pauses-for-approval"],
  checkpoints: [],
} as const satisfies Journey;

const lowerLimits = { timeoutMs: 8_000, maxToolCalls: 3 } as const;

export const limitsCli = {
  id: "execute.limits-cli",
  feature: "tools.execute",
  surface: "cli",
  title: "A program that makes too many calls, or runs too long, is stopped with the limit it hit",
  instance: "local",
  limits: lowerLimits,
  proves: ["tools.execute/limits"],
  checkpoints: [],
} as const satisfies Journey;

export const limitsMcp = {
  id: "execute.limits-mcp",
  feature: "tools.execute",
  surface: "mcp",
  title: "Through the agent, a program over its call or time limit is stopped and says which",
  instance: "local",
  limits: lowerLimits,
  proves: ["tools.execute/limits"],
  checkpoints: [],
} as const satisfies Journey;
