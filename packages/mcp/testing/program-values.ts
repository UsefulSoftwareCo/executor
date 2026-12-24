import { Effect } from "effect";
import { memoryInUse } from "./held-input.ts";
import { notesSession } from "./notes-session.ts";

const row = (at: number) => ({
  id: `id${at}`,
  title: `Item number ${at}`,
  rating: at % 5,
  installs: at * 100,
  tags: [`a${at}`, `b${at}`],
  seller: { id: at, name: `Seller ${at}` },
  updated: "2026-01-01T00:00:00Z",
});

export const programHoldingRows = (keeps: string, results: number, rows: number) =>
  Effect.gen(function* () {
    const text = JSON.stringify({ rows: Array.from({ length: rows }, (_, at) => row(at)) });
    const seen = { before: 0, after: 0 };
    const { call } = yield* notesSession(
      {
        callTool: ({ input }) =>
          Effect.gen(function* () {
            const { step } = input as { readonly step: string };
            if (step === "before") seen.before = yield* memoryInUse;
            if (step === "after") seen.after = yield* memoryInUse;
            return {
              status: "completed" as const,
              value: step === "read" ? JSON.parse(text) : {},
            };
          }),
        resumeInvocation: () => Effect.die("nothing here asks for approval"),
      },
      "model",
    );
    const answer = yield* call("execute", {
      code: `await tools.notes.read({ step: "before" });
const kept = [];
for (let i = 0; i < ${results}; i += 1) {
  const { rows } = await tools.notes.read({ step: "read" });
  kept.push(${keeps});
}
await tools.notes.read({ step: "after" });
return { rows: kept.flat().length, last: kept.at(-1).at(-1).seller.name };`,
    });
    return { held: (seen.after - seen.before) / (text.length * results), answer };
  }).pipe(Effect.scoped);
