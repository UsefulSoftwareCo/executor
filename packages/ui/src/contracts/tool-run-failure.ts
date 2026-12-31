import type { ToolCallFailed } from "@executor-js/sdk";

export const unknownChange = "It may have already made changes. Check before trying again.";

const neverRan = (failure: ToolCallFailed) =>
  failure.notSent === true || failure.stopped?.tag === "NotStarted";

export const toolRunAdvice = (failure: ToolCallFailed, readOnly: boolean): string =>
  readOnly || failure.mayHaveWritten === true || neverRan(failure)
    ? failure.recovery.action
    : unknownChange;
