import { Effect, FileSystem, Option, Path, Schema } from "effect";
import { KnownResultJson, type KnownResult } from "../../contracts/gate.ts";

export const makeKnownStore = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const fileOf = (kind: string, step: string, key: string) =>
      path.join(directory, kind, step, `${key}.json`);

    const read = (kind: string, step: string, key: string) =>
      Effect.gen(function* () {
        const file = fileOf(kind, step, key);
        if (!(yield* fs.exists(file))) return Option.none<KnownResult>();
        return Schema.decodeUnknownOption(KnownResultJson)(yield* fs.readFileString(file));
      });

    const write = (kind: string, result: KnownResult) =>
      Effect.gen(function* () {
        const file = fileOf(kind, result.step, result.key);
        yield* fs.makeDirectory(path.dirname(file), { recursive: true });
        yield* fs.writeFileString(file, Schema.encodeSync(KnownResultJson)(result));
      });

    return {
      directory,
      exact: (step: string, key: string) => read("exact", step, key),
      fine: (step: string, key: string) => read("fine", step, key),
      admission: (key: string) => read("admission", "admission", key),
      record: (result: KnownResult, fineKey: string) =>
        Effect.all([write("exact", result), write("fine", { ...result, key: fineKey })], {
          discard: true,
        }),
      recordAdmission: (result: KnownResult) => write("admission", result),
    };
  });

export type KnownStore = Effect.Success<ReturnType<typeof makeKnownStore>>;
