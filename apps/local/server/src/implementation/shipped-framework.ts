import { Effect, FileSystem, Option, Path, Schema } from "effect";

const PackedManifest = Schema.fromJsonString(
  Schema.Struct({ version: Schema.NonEmptyString, files: Schema.Array(Schema.String) }),
);

export const shippedFramework = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const located = Option.getOrUndefined(
    yield* Effect.option(Effect.try(() => import.meta.resolve("apps/runtime.json"))),
  );
  if (located === undefined) return Option.none();
  const runtime = yield* path.fromFileUrl(new URL(located));
  if (!(yield* fs.exists(runtime))) return Option.none();
  const directory = path.dirname(runtime);
  const manifest = yield* fs.readFileString(path.join(directory, "package.json"));
  const { version, files } = yield* Schema.decodeUnknownEffect(PackedManifest)(manifest);
  const read = yield* Effect.cached(
    Effect.gen(function* () {
      const content: Record<string, string> = { "package.json": manifest };
      for (const entry of files) {
        const target = path.join(directory, entry);
        if ((yield* fs.stat(target)).type === "File") {
          content[entry] = yield* fs.readFileString(target);
          continue;
        }
        for (const nested of (yield* fs.readDirectory(target, { recursive: true })).toSorted()) {
          const file = path.join(target, nested);
          if ((yield* fs.stat(file)).type === "File")
            content[`${entry}/${nested.split(path.sep).join("/")}`] =
              yield* fs.readFileString(file);
        }
      }
      return JSON.stringify(content);
    }),
  );
  return Option.some({ version, files: read });
});
