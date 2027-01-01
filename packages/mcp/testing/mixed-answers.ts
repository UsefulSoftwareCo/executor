import type { Json } from "effect/Schema";
import { AnswerAdmission } from "@executor-js/sdk/core";
import { Effect } from "effect";
import { fileOf } from "../../sdk/testing/large-answers.ts";
import type { AppCapabilities, AppInvocation } from "../../sdk/src/implementation/app-runner.ts";
import {
  answersKept,
  remoteAppRunner,
  serveAppRunner,
  type RemoteAnswer,
  type RemoteCapabilities,
} from "../../sdk/src/implementation/remote-app-runner.ts";
import type { ResultLimits } from "../src/contracts/execute.ts";
import { memoryInUse } from "./held-input.ts";
import { notesSession } from "./notes-session.ts";

const words = Array.from({ length: 4_096 }, (_, at) =>
  ((at + 1) * 2_654_435_761).toString(36).slice(-7),
);
const noteAt = (at: number) => ({
  at: "2026-01-01T00:00:00Z",
  by: "someone",
  text: Array.from({ length: 26 }, (_, word) => words[(at * 31 + word * word * 17) % 4_096]).join(
    " ",
  ),
});
const noteChars = JSON.stringify(noteAt(0)).length + 1;
const notesOf = (characters: number): Json => ({
  notes: Array.from({ length: Math.ceil((characters * 1.02) / noteChars) }, (_, at) => noteAt(at)),
});
const contentOf = ({ size, file }: Wanted): Json => (file ? fileOf(size) : notesOf(size));
interface Wanted {
  readonly size: number;
  readonly file: boolean;
}
const invocationOf = (input: Wanted) =>
  ({
    app: "app_notes",
    build: "bld_notes",
    database: false,
    command: { operation: "call", tool: "read", input },
    accounts: { app: {}, user: {} },
    headers: {},
  }) as unknown as AppInvocation;
const capabilities: AppCapabilities = {
  load: () => Promise.reject(new Error("unused")),
  elicit: null,
  controls: null,
};

const appsServer = () => {
  const made = new Map<string, RemoteAnswer>();
  const keptUntil = answersKept();
  const served = serveAppRunner(
    {
      invoke: ({ command }) =>
        Effect.succeed(contentOf((command as unknown as { readonly input: Wanted }).input)),
      declare: () => Effect.die("unused"),
    },
    () => Effect.die("unused"),
    keptUntil,
  );
  return remoteAppRunner({
    invoke: (encoded: string, sent: RemoteCapabilities) =>
      Effect.gen(function* () {
        const key = `${sent.room === undefined ? "text" : "packed"} ${encoded}`;
        const ready = made.get(key);
        const answer = ready ?? (yield* served.invoke(encoded, sent));
        made.set(key, answer);
        if (ready !== undefined && sent.room !== undefined) yield* keptUntil(sent.room)(ready);
        yield* Effect.sleep(20);
        return structuredClone(answer);
      }),
    declare: () => Effect.die("unused"),
  } as unknown as Parameters<typeof remoteAppRunner>[0]);
};

export const knownThenTogether = (
  sizes: {
    readonly known: readonly number[];
    readonly together: readonly number[];
    readonly files: boolean;
  },
  results: ResultLimits,
) => {
  const answers = Effect.gen(function* () {
    const seen = { most: 0, whole: 0 };
    const server = appsServer();
    let before = 0;
    const { measured } = yield* notesSession(
      {
        callTool: ({ input }) =>
          Effect.gen(function* () {
            const wanted = input as unknown as Wanted;
            const value = (yield* server
              .invoke(invocationOf({ size: wanted.size, file: wanted.file }), capabilities)
              .pipe(Effect.orDie)) as Json;
            if (wanted.size >= 1_000_000)
              seen.most = Math.max(seen.most, (yield* memoryInUse) - before);
            return { status: "completed" as const, value };
          }),
        resumeInvocation: () => Effect.die("nothing here asks for approval"),
      },
      "model",
      { results },
    );
    const read = (size: number, of: number) =>
      measured("call", {
        calls: { path: "tools.notes.read", input: { size, file: sizes.files, of } },
      });
    for (const size of new Set([...sizes.known, ...sizes.together]))
      for (const admission of [undefined, () => Effect.void])
        yield* server
          .invoke(invocationOf({ size, file: sizes.files }), capabilities)
          .pipe(Effect.provideService(AnswerAdmission, admission), Effect.orDie);
    for (const [of, size] of sizes.known.entries()) yield* read(size, of);
    before = yield* memoryInUse;
    seen.most = 0;
    yield* Effect.forEach(
      sizes.together,
      (size, of) =>
        Effect.map(read(size, 1_000 + of), ({ characters }) => {
          if (characters >= size) seen.whole += 1;
        }),
      { concurrency: "unbounded", discard: true },
    );
    return seen;
  }).pipe(Effect.scoped);
  return Effect.promise(() => Effect.runPromise(answers));
};
