import { Effect, type Scope } from "effect";

// external: the line alchemy's LocalWorkerProvider logs when a Worker's process could not be started. It starts that Worker again only when one of its source files changes. A line of a build that Cloud runs carries its own level, so it never matches.
const failedStart = /^\[[\d:.]+\] ERROR \(#\d+\): \[([A-Za-z]+)\] Error(?=\s|$)/u;
const nextEntry = /^\[\d{2}:\d{2}:\d{2}\.\d{3}\] /u;
const restOfErrorMillis = 1_000;

export const startErrors = (options: {
  readonly scope: Scope.Scope;
  readonly isUp: (part: string) => Effect.Effect<boolean>;
  readonly report: (detail: string) => Effect.Effect<unknown>;
}) => {
  let error: Array<string> | undefined;
  return (line: string) =>
    Effect.gen(function* () {
      const part = failedStart.exec(line)?.[1];
      if (part === undefined) {
        if (nextEntry.test(line)) error = undefined;
        else error?.push(line);
        return;
      }
      if (yield* options.isUp(part)) return;
      const lines = [line];
      error = lines;
      yield* Effect.sleep(restOfErrorMillis).pipe(
        Effect.andThen(options.isUp(part)),
        Effect.flatMap((up) =>
          up
            ? Effect.void
            : options.report(
                `${part} reported an error, and alchemy dev doesn't start it again until a source file changes:\n${lines.join("\n")}`,
              ),
        ),
        Effect.forkIn(options.scope, { startImmediately: true }),
      );
    });
};
