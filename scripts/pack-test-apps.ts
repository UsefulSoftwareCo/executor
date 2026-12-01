import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, FileSystem, Path, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const Packed = Schema.NonEmptyArray(Schema.Struct({ filename: Schema.String }));

NodeRuntime.runMain(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
    const directory = yield* fs.makeTempDirectoryScoped();
    const npm =
      process.platform === "win32"
        ? {
            command: process.execPath,
            prefix: [path.join(path.dirname(process.execPath), "node_modules/npm/bin/npm-cli.js")],
          }
        : { command: "npm", prefix: [] };
    const pack = (staged: string, archive: string) =>
      Effect.gen(function* () {
        const packed = yield* processes
          .string(
            ChildProcess.make(
              npm.command,
              [
                ...npm.prefix,
                "pack",
                staged,
                "--json",
                "--ignore-scripts",
                "--pack-destination",
                directory,
              ],
              { stdout: "pipe", stderr: "ignore" },
            ),
          )
          .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Packed))));
        yield* fs.copyFile(path.join(directory, packed[0].filename), archive);
      });
    yield* fs.makeDirectory(".local/test-runtime", { recursive: true });
    yield* pack("packages/apps/dist", ".local/test-runtime/apps.tgz");
    const staged = yield* processes.exitCode(
      ChildProcess.make(process.execPath, ["packages/apps-next/scripts/stage.mjs"], {
        stdout: "inherit",
        stderr: "inherit",
      }),
    );
    if (staged !== 0)
      return yield* Effect.die(new Error(`Staging apps 2 failed with exit code ${staged}.`));
    yield* pack("packages/apps-next/dist", ".local/test-runtime/apps-next.tgz");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
