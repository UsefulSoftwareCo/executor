import { Effect } from "effect";
import { memoryInUse } from "./held-input.ts";
import { notesSession } from "./notes-session.ts";

export const programKeepingExcerpts = (excerpt: string, texts: number, characters: number) =>
  Effect.gen(function* () {
    const seen = { calls: 0, before: 0, after: 0 };
    const { call } = yield* notesSession(
      {
        callTool: () =>
          Effect.gen(function* () {
            seen.calls += 1;
            if (seen.calls === 1) seen.before = yield* memoryInUse;
            if (seen.calls > texts) seen.after = yield* memoryInUse;
            const text = `${seen.calls} `.repeat(characters).slice(0, characters);
            return {
              status: "completed" as const,
              value: { text: Buffer.from(text).toString("latin1") },
            };
          }),
        resumeInvocation: () => Effect.die("nothing here asks for approval"),
      },
      "model",
    );
    const answer = yield* call("execute", {
      code: `const kept = [];
for (let i = 0; i < ${texts}; i += 1) {
  const { text } = await tools.notes.read({});
  kept.push(${excerpt});
}
await tools.notes.read({});
return kept;`,
    });
    return { textsHeld: (seen.after - seen.before) / characters, answer };
  }).pipe(Effect.scoped);
