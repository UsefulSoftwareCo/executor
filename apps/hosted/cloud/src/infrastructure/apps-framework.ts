import { createHash } from "node:crypto";
import { Effect, FileSystem, Path, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { AppsFramework, frameworkFile } from "../contracts/deploy-bundles.ts";

const Packed = Schema.NonEmptyArray(Schema.Struct({ filename: Schema.String }));
const PackedManifest = Schema.fromJsonString(Schema.Struct({ version: Schema.NonEmptyString }));

export class AppsFrameworkUnpackable extends Schema.TaggedError<AppsFrameworkUnpackable>()(
  "AppsFrameworkUnpackable",
  { message: Schema.String },
) {}

export const packAppsFramework = (root: string, directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
    const scratch = yield* fs.makeTempDirectoryScoped();
    const packed = yield* processes
      .string(
        ChildProcess.make(
          "npm",
          [
            "pack",
            path.join(root, "packages/apps/dist"),
            "--json",
            "--ignore-scripts",
            "--pack-destination",
            scratch,
          ],
          { stdout: "pipe", stderr: "ignore" },
        ),
      )
      .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Packed))));
    yield* processes.string(
      ChildProcess.make("tar", ["-xzf", path.join(scratch, packed[0].filename), "-C", scratch]),
    );
    const packageRoot = path.join(scratch, "package");
    const files: Record<string, string> = {};
    const entries = (yield* fs.readDirectory(packageRoot, { recursive: true })).toSorted();
    for (const entry of entries) {
      const file = path.join(packageRoot, entry);
      if ((yield* fs.stat(file)).type === "File")
        files[entry.split(path.sep).join("/")] = yield* fs.readFileString(file);
    }
    const manifest = files["package.json"];
    if (manifest === undefined)
      return yield* new AppsFrameworkUnpackable({
        message: "The packed apps package holds no package.json",
      });
    const { version } = yield* Schema.decodeUnknownEffect(PackedManifest)(manifest);
    const content = JSON.stringify(files);
    yield* fs.makeDirectory(directory, { recursive: true });
    yield* fs.writeFileString(path.join(directory, frameworkFile), content);
    return {
      version,
      digest: createHash("sha256").update(content).digest("hex"),
    } satisfies AppsFramework;
  }).pipe(
    Effect.scoped,
    Effect.mapError((cause) =>
      Schema.is(AppsFrameworkUnpackable)(cause)
        ? cause
        : new AppsFrameworkUnpackable({
            message: `Packing packages/apps/dist failed (run bun run apps:build first): ${String(cause)}`,
          }),
    ),
  );
