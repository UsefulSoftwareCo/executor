import type { Json } from "@executor-js/sdk/core";
import { Effect } from "effect";
import { heldByPrograms, unfinishedResultBytes } from "../src/implementation/executions.ts";
import { memoryInUse } from "./held-input.ts";
import { notesSession } from "./notes-session.ts";

export const heldWhileRunning = (value: Json, keeps: string, results: number) =>
  Effect.gen(function* () {
    const seen = { received: 0, alive: 0, text: 0 };
    const { call } = yield* notesSession(
      {
        callTool: ({ input }) =>
          Effect.gen(function* () {
            const { step } = input as { readonly step: string };
            if (step !== "after")
              return { status: "completed" as const, value: structuredClone(value) };
            yield* memoryInUse;
            heldByPrograms();
            Object.assign(seen, heldByPrograms(), { received: unfinishedResultBytes() });
            return { status: "completed" as const, value: {} };
          }),
        resumeInvocation: () => Effect.die("nothing here asks for approval"),
      },
      "model",
      { results: { singleBytes: 1e9, memoryBytes: 1e9, copiesWhileAnswering: 1 } },
    );
    const answer = yield* call("execute", {
      code: `const kept = [];
for (let i = 0; i < ${results}; i += 1) {
  const got = await tools.notes.read({ step: "read" });
  kept.push(${keeps});
}
await tools.notes.read({ step: "after" });
return kept.length;`,
    });
    return { ...seen, answer, left: heldByPrograms(), leftReceived: unfinishedResultBytes() };
  }).pipe(Effect.scoped);
