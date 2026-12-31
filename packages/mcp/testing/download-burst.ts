import { Effect } from "effect";
import type { ResultLimits } from "../src/contracts/execute.ts";
import { unfinishedResultBytes } from "../src/implementation/executions.ts";
import { memoryInUse } from "./held-input.ts";
import { notesSession } from "./notes-session.ts";

const allAsked = Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 200)));

export const downloadsThenReconnects = (
  downloads: number,
  characters: number,
  reconnects: number,
  results: ResultLimits,
  files: "one file" | "different files" = "one file",
) =>
  Effect.gen(function* () {
    const seen = { ran: 0, most: 0, before: 0, whole: 0, listed: 0, largestPiece: 0, held: 0 };
    const sample = Effect.map(memoryInUse, (now) => {
      seen.most = Math.max(seen.most, now - seen.before);
    });
    const { measured, list } = yield* notesSession(
      {
        callTool: () =>
          Effect.gen(function* () {
            const file = (seen.ran += 1);
            if (files === "different files") yield* allAsked;
            const blob = Buffer.alloc((characters * 3) / 4, file).toString("base64");
            yield* sample;
            seen.held = Math.max(seen.held, unfinishedResultBytes());
            return {
              status: "completed" as const,
              value: { file: { type: "resource", resource: { uri: "file:///a", blob } } },
            };
          }),
        resumeInvocation: () => Effect.die("nothing here asks for approval"),
      },
      "model",
      { results },
    );
    seen.before = yield* memoryInUse;
    const answered = <A>(request: Effect.Effect<A>, count: (answer: A) => void) =>
      Effect.runPromise(Effect.asVoid(Effect.map(request, count)));
    yield* Effect.promise(() =>
      Promise.all([
        ...Array.from({ length: downloads }, (_, at) =>
          answered(
            measured("call", {
              calls: {
                path: "tools.notes.download",
                input: { id: files === "one file" ? "same" : `file ${at}` },
              },
            }),
            (received) => {
              seen.largestPiece = Math.max(seen.largestPiece, received.largestPiece);
              if (received.characters >= characters) seen.whole += 1;
            },
          ),
        ),
        ...Array.from({ length: reconnects }, () =>
          answered(list, (answer) => {
            if (answer.includes('"tools"')) seen.listed += 1;
          }),
        ),
      ]).then(() => undefined),
    );
    yield* sample;
    return { ...seen, left: unfinishedResultBytes() };
  }).pipe(Effect.scoped);
