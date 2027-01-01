import { AppId, OwnerId, VersionId, type Executor, type SourceFiles } from "@executor-js/sdk/core";
import { Effect, Result } from "effect";
import { withSourceWarnings } from "../src/implementation/deploy-source-warnings.ts";
import { compareCharacters, missingChanges } from "../src/implementation/unsaved-changes.ts";

const app = AppId.make("app_invoices");
const owner = OwnerId.make("local");
const filesOf = (index: string): SourceFiles => [{ path: "index.ts", content: index }];

const uniqueWords = () => {
  let count = 0;
  return (length: number) => {
    const words: Array<string> = [];
    for (let size = 0; size < length; size += (words.at(-1)?.length ?? 0) + 1)
      words.push((count++).toString(36));
    return words.join(" ");
  };
};
export const shapes = {
  "lines of code": { running: [2_500, 80], next: [2_500, 75] },
  "lost lines of 7,400 characters": { running: [40, 7_400], next: [400, 740] },
  "lost lines of 100,000 characters": { running: [4, 100_000], next: [400, 480] },
} as const;

export const comparisonMillis = (shape: keyof typeof shapes) => {
  const line = uniqueWords();
  const text = ([count, length]: readonly [number, number]) =>
    Array.from({ length: count }, () => line(length)).join("\n");
  const { running, next } = shapes[shape];
  const sources = {
    saved: filesOf(shape === "lines of code" ? text(running) : "const a = 1;"),
    running: filesOf(text(running)),
    next: filesOf(text(next)),
  };
  return Math.min(
    ...Array.from({ length: 3 }, () => {
      const start = performance.now();
      missingChanges(sources);
      return performance.now() - start;
    }),
  );
};

type Read =
  | "answers"
  | "answers during the deploy"
  | "fails"
  | "never ends"
  | "lookup fails"
  | "lookup never ends"
  | "lookup is slow";

export const slowDeploy = 5_000;
export const slowLookup = 1_000;

export const tooLarge = "x".repeat(compareCharacters + 1);

export const deployed = (sources: {
  readonly saved: string;
  readonly running: string;
  readonly next: string;
  readonly read?: Read;
}) => {
  const slow = sources.read === "answers during the deploy";
  const versions = {
    dpl_running: filesOf(sources.running),
    dpl_next: filesOf(sources.next),
  };
  let active: keyof typeof versions = "dpl_running";
  const lookup = Effect.sync(() => active);
  const compareSources: Executor["apps"]["compareSources"] = (_input, use) => {
    const compared = (running: keyof typeof versions) =>
      Effect.sync(() =>
        Result.succeed(
          use({
            running: { id: VersionId.make(running), saved: false },
            sources: {
              running: versions[running],
              saved: { commit: undefined, files: filesOf(sources.saved) },
              next: filesOf(sources.next),
            },
          }),
        ),
      );
    switch (sources.read ?? "answers") {
      case "lookup fails":
        return Effect.die(new Error("The database is not reachable."));
      case "lookup never ends":
        return Effect.never;
      case "fails":
        return Effect.succeed(Effect.die(new Error("The store is not reachable.")));
      case "never ends":
        return Effect.succeed(Effect.never);
      case "lookup is slow":
        return Effect.map(Effect.delay(lookup, slowLookup), compared);
      case "answers":
        return Effect.map(lookup, compared);
      case "answers during the deploy":
        return Effect.map(lookup, (running) => Effect.delay(compared(running), slowDeploy));
    }
  };
  const answer: {
    readonly version: { readonly id: string };
    readonly warnings?: ReadonlyArray<{ readonly code: string; readonly message: string }>;
  } = { version: { id: "dpl_next" } };
  return Effect.gen(function* () {
    const { version, warnings = [] } = yield* withSourceWarnings(
      { compareSources },
      { app, owner, files: filesOf(sources.next) },
      Effect.sync(() => {
        active = "dpl_next";
        return answer;
      }).pipe(Effect.delay(slow ? slowDeploy : 0)),
    );
    const { attributes } = yield* Effect.currentSpan;
    return {
      version: version.id,
      codes: warnings.map(({ code }) => code),
      said: warnings.map(({ message }) => message).join("\n"),
      traced: attributes.get("executor.deploy.source_not_compared"),
    };
  }).pipe(Effect.withSpan("deploy"), Effect.orDie);
};
