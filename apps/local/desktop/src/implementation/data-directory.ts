import { Effect, FileSystem, Predicate } from "effect";

const namesIn = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.readDirectory(directory).pipe(
      Effect.catchIf(
        (error) => Predicate.isTagged(error.reason, "NotFound"),
        () => Effect.succeed<Array<string>>([]),
      ),
    );
  });

export const holdsData = (directory: string) =>
  namesIn(directory).pipe(
    Effect.map((names) =>
      names.some((name) => name === "installation.json" || name.endsWith(".pglite")),
    ),
    Effect.orElseSucceed(() => true),
  );
