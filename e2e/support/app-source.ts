import { Effect, FileSystem, Option, Path } from "effect";

export interface AppSourceFile {
  readonly path: string;
  readonly content: string;
}

export const skippedInAppSource = [".git", "node_modules", ".DS_Store"];

export const readAppDirectory = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = path.resolve(directory);
    const files: Array<AppSourceFile> = [];
    const walk = (relative: string): Effect.Effect<void, unknown> =>
      Effect.gen(function* () {
        const names = (yield* fs.readDirectory(path.join(root, relative))).sort();
        for (const name of names) {
          if (skippedInAppSource.includes(name)) continue;
          const entry = relative === "" ? name : `${relative}/${name}`;
          const location = path.join(root, entry);
          if (Option.isSome(yield* Effect.option(fs.readLink(location)))) continue;
          const info = yield* fs.stat(location);
          if (info.type === "Directory") yield* walk(entry);
          else if (info.type === "File")
            files.push({
              path: entry,
              content: (yield* fs.readFileString(location)).replaceAll("\r\n", "\n"),
            });
        }
      });
    yield* walk("");
    return files as ReadonlyArray<AppSourceFile>;
  });
