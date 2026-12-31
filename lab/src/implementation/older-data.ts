import { fileURLToPath } from "node:url";
import { Effect, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { OlderDataFacts } from "../contracts/older-data.ts";

export class OlderDataUnreadable extends Schema.TaggedError<OlderDataUnreadable>()(
  "OlderDataUnreadable",
  { archive: Schema.String, detail: Schema.String },
) {
  override get message() {
    return `The data folder of an older version in ${this.archive} could not be read: ${this.detail}`;
  }
}

export const olderDataArchive = (product: "local" | "self-host", release: string) =>
  fileURLToPath(new URL(`../../older-data/${product}-${release}.tar.xz`, import.meta.url));

const tar = (archive: string, args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const child = yield* spawner.spawn(
        ChildProcess.make("tar", args, { stdin: "ignore", stdout: "pipe", stderr: "pipe" }),
      );
      const [stdout, stderr, code] = yield* Effect.all(
        [
          child.stdout.pipe(Stream.decodeText, Stream.mkString),
          child.stderr.pipe(Stream.decodeText, Stream.mkString),
          child.exitCode,
        ],
        { concurrency: 3 },
      );
      if (code !== 0) return yield* new OlderDataUnreadable({ archive, detail: stderr.trim() });
      return stdout;
    }),
  ).pipe(
    Effect.catchTag("PlatformError", (error) =>
      Effect.fail(new OlderDataUnreadable({ archive, detail: error.message })),
    ),
  );

export const olderDataFacts = (archive: string) =>
  tar(archive, ["-xJOf", archive, "facts.json"]).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(OlderDataFacts))),
    Effect.catchTag("SchemaError", (error) =>
      Effect.fail(new OlderDataUnreadable({ archive, detail: error.message })),
    ),
  );

export const unpackOlderData = (archive: string, dataDirectory: string) =>
  Effect.asVoid(
    tar(archive, ["-xJf", archive, "-C", dataDirectory, "--strip-components=1", "data"]),
  );
