import { CurrentMcpExecution } from "@executor-js/mcp";
import { Effect } from "effect";
import { CurrentRequest } from "./served-request.ts";

export const answersBeforeItEnds = Effect.gen(function* () {
  const inProgram = (yield* CurrentMcpExecution) !== undefined;
  return inProgram && (yield* CurrentRequest)?.answersFirst === true;
});
