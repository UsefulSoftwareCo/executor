import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, FileSystem, Path, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { packageIntegrity, readPacked, serveNpmRegistry } from "./npm-registry-server.ts";

export class NpmPackFailed extends Schema.TaggedError<NpmPackFailed>()("NpmPackFailed", {
  detail: Schema.String,
}) {
  override get message() {
    return `Packing the package the npm registry stand-in serves failed: ${this.detail}`;
  }
}

export interface PackedForRegistry {
  readonly directory: string;
  readonly name: string;
  readonly version: string;
  readonly integrity: string;
}

const Manifest = Schema.Struct({ name: Schema.String, version: Schema.String });

export const packForRegistry = (options: { readonly from: string; readonly out: string }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const manifestText = yield* fs.readFileString(path.join(options.from, "package.json"));
      const manifest = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Manifest))(
        manifestText,
      );
      yield* fs.remove(options.out, { recursive: true, force: true });
      const scratch = path.join(options.out, "pack");
      yield* fs.makeDirectory(scratch, { recursive: true });
      const child = yield* spawner.spawn(
        ChildProcess.make(
          "npm",
          ["pack", options.from, "--ignore-scripts", "--pack-destination", scratch],
          {
            stdout: "pipe",
            stderr: "pipe",
            stdin: "ignore",
            env: {
              npm_config_update_notifier: "false",
              npm_config_audit: "false",
              npm_config_fund: "false",
              npm_config_offline: "true",
            },
            extendEnv: true,
          },
        ),
      );
      const [, stderr, code] = yield* Effect.all(
        [
          child.stdout.pipe(Stream.decodeText, Stream.mkString),
          child.stderr.pipe(Stream.decodeText, Stream.mkString),
          child.exitCode,
        ],
        { concurrency: 3 },
      );
      const packed = (yield* fs.readDirectory(scratch)).filter((file) => file.endsWith(".tgz"));
      if (code !== 0 || packed.length !== 1)
        return yield* new NpmPackFailed({
          detail: `npm pack ${options.from} exited ${code}: ${stderr.trim()}`,
        });
      yield* fs.rename(path.join(scratch, packed[0]!), path.join(options.out, "package.tgz"));
      yield* fs.remove(scratch, { recursive: true });
      yield* fs.writeFileString(path.join(options.out, "package.json"), manifestText);
      const tarball = yield* fs.readFile(path.join(options.out, "package.tgz"));
      return {
        directory: options.out,
        name: manifest.name,
        version: manifest.version,
        integrity: packageIntegrity(tarball).integrity,
      } satisfies PackedForRegistry;
    }),
  ).pipe(
    Effect.catchTags({
      PlatformError: (error) => Effect.fail(new NpmPackFailed({ detail: error.message })),
      SchemaError: (error) => Effect.fail(new NpmPackFailed({ detail: error.message })),
    }),
  );

export const serveNpmTarball = (files: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "lab-npm-" });
    const from = path.join(directory, "package");
    yield* fs.makeDirectory(from);
    for (const [file, content] of Object.entries(files))
      yield* fs.writeFileString(path.join(from, file), content);
    const packed = yield* packForRegistry({ from, out: path.join(directory, "out") });
    const server = yield* Effect.acquireRelease(
      Effect.promise(() =>
        serveNpmRegistry(readPacked(packed.directory), () => {}, { host: "127.0.0.1", port: 0 }),
      ),
      (opened) => Effect.promise(() => new Promise<void>((done) => opened.close(() => done()))),
    );
    const address = server.address();
    if (address === null || typeof address === "string")
      return yield* new NpmPackFailed({ detail: "The registry did not bind a TCP port." });
    return `http://127.0.0.1:${address.port}/${packed.name}/-/${packed.name}-${packed.version}.tgz`;
  }).pipe(Effect.provide(NodeServices.layer));
