import { Effect, FileSystem, Path, Schema } from "effect";
import {
  StoredSourceJson,
  scoreboardSourceVersion,
  sourceKinds,
  type Origin,
  type SourceKind,
  type StoredSource,
} from "../../contracts/scoreboard.ts";

export class RecordUnreadable extends Schema.TaggedError<RecordUnreadable>()("RecordUnreadable", {
  file: Schema.String,
  detail: Schema.String,
}) {
  override get message() {
    return `${this.file} is not a scoreboard source record: ${this.detail}`;
  }
}

export const forEachSource = (directory: string, use: (source: StoredSource) => void) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    for (const kind of sourceKinds) {
      const folder = path.join(directory, kind);
      if (!(yield* fs.exists(folder))) continue;
      const names = (yield* fs.readDirectory(folder))
        .filter((name) => name.endsWith(".json"))
        .toSorted();
      for (const name of names) {
        const file = path.join(folder, name);
        const text = yield* fs.readFileString(file);
        const source = yield* Schema.decodeUnknownEffect(StoredSourceJson)(text).pipe(
          Effect.mapError((error) => new RecordUnreadable({ file, detail: error.message })),
        );
        if (source.kind !== kind)
          return yield* new RecordUnreadable({
            file,
            detail: `it says ${source.kind} but sits under ${kind}`,
          });
        use(source);
      }
    }
  });

export const readSources = (directory: string) =>
  Effect.gen(function* () {
    const sources: Array<StoredSource> = [];
    yield* forEachSource(directory, (source) => {
      sources.push(source);
    });
    return sources;
  });

export const writeSource = (
  directory: string,
  input: {
    readonly kind: SourceKind;
    readonly id: string;
    readonly origin: Origin;
    readonly ref: string | null;
    readonly addedAt: string;
    readonly body: unknown;
  },
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const source: StoredSource = { schema: scoreboardSourceVersion, ...input };
    const text = yield* Schema.encodeEffect(StoredSourceJson)(source).pipe(
      Effect.mapError((error) => new RecordUnreadable({ file: input.id, detail: error.message })),
    );
    const folder = path.join(directory, input.kind);
    yield* fs.makeDirectory(folder, { recursive: true });
    const file = path.join(folder, `${input.id}.json`);
    yield* fs.writeFileString(file, `${text}\n`);
    return file;
  });
