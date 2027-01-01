import { expect } from "@effect/vitest";
import { property, settled, tests } from "@executor-js/lab";
import { Effect, FileSystem, Path, Schema } from "effect";
import { NodeServices } from "@effect/platform-node";
import { offlineInstall, runCommand } from "../src/implementation/patched-copy.ts";
import declarations from "./patched-copy.verifies.ts";

const postgres = `@embedded-postgres/${process.platform}-${process.arch}`;

const withoutSymlinks = (fs: FileSystem.FileSystem, path: Path.Path, from: string, to: string) =>
  Effect.gen(function* () {
    for (const entry of yield* fs.readDirectory(from, { recursive: true })) {
      const source = path.join(from, entry);
      const info = yield* fs.lstat(source);
      if (info.type !== "File") continue;
      yield* fs.makeDirectory(path.dirname(path.join(to, entry)), { recursive: true });
      yield* fs.copyFile(source, path.join(to, entry));
    }
  });

const project = (fs: FileSystem.FileSystem, path: Path.Path, directory: string) =>
  Effect.gen(function* () {
    const installed = path.dirname(path.dirname(new URL(import.meta.resolve(postgres)).pathname));
    yield* withoutSymlinks(fs, path, installed, path.join(directory, "pg"));
    const Manifest = Schema.Record(Schema.String, Schema.Unknown);
    const manifest = Schema.decodeUnknownSync(Schema.fromJsonString(Manifest))(
      yield* fs.readFileString(path.join(installed, "package.json")),
    );
    const { devDependencies: _devDependencies, ...own } = manifest;
    yield* fs.writeFileString(path.join(directory, "pg", "package.json"), JSON.stringify(own));
    yield* fs.makeDirectory(path.join(directory, "dugite"), { recursive: true });
    yield* fs.writeFileString(
      path.join(directory, "dugite", "package.json"),
      JSON.stringify({
        name: "dugite",
        version: "0.0.0",
        scripts: { postinstall: 'node -e "process.exit(1)"' },
      }),
    );
    yield* fs.writeFileString(
      path.join(directory, "bunfig.toml"),
      '[install]\nregistry = "http://127.0.0.1:9/"\n',
    );
    yield* fs.writeFileString(
      path.join(directory, "package.json"),
      JSON.stringify({
        name: "copy",
        private: true,
        dependencies: { dugite: "file:./dugite", [postgres]: "file:./pg" },
        trustedDependencies: ["dugite", postgres],
      }),
    );
  });

const workerdProject = (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  directory: string,
  installed: boolean,
) =>
  Effect.gen(function* () {
    const program = "@cloudflare/workerd-this-platform";
    const write = (file: string, text: string) =>
      fs
        .makeDirectory(path.dirname(path.join(directory, file)), { recursive: true })
        .pipe(Effect.andThen(fs.writeFileString(path.join(directory, file), text)));
    yield* write(
      "script/package.json",
      JSON.stringify({ name: "workerd", version: "0.0.0", bin: { workerd: "bin/workerd" } }),
    );
    yield* write("script/bin/workerd", "the script that starts the program\n");
    yield* write("program/package.json", JSON.stringify({ name: program, version: "0.0.0" }));
    yield* write("program/bin/workerd", "the program\n");
    yield* write("bunfig.toml", '[install]\nregistry = "http://127.0.0.1:9/"\n');
    yield* write(
      "package.json",
      JSON.stringify({
        name: "copy",
        private: true,
        dependencies: {
          workerd: "file:./script",
          ...(installed ? { [program]: "file:./program" } : {}),
        },
      }),
    );
  });

tests(declarations, {
  "installs-with-no-network": property(
    {
      downloaded: Schema.Literals(["bin/git", "libexec/git-core/git-remote-http", "etc/gitconfig"]),
    },
    ({ downloaded }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* fs.makeTempDirectoryScoped({ prefix: "patched-copy-root-" });
          const copy = yield* fs.makeTempDirectoryScoped({ prefix: "patched-copy-copy-" });
          yield* project(fs, path, root);
          yield* project(fs, path, copy);
          const installedRoot = path.join(root, "node_modules", "dugite", "git", downloaded);
          yield* fs.makeDirectory(path.dirname(installedRoot), { recursive: true });
          yield* fs.writeFileString(installedRoot, "downloaded once, by the checkout's install\n");
          const installed = yield* settled(offlineInstall({ root, directory: copy }));
          expect(installed).toBeUndefined();
          const carried = path.join(copy, "node_modules", "dugite", "git", downloaded);
          expect(yield* fs.readFileString(carried)).toBe(
            "downloaded once, by the checkout's install\n",
          );
          const initdb = yield* runCommand(
            path.join(copy, "node_modules", postgres, "native", "bin", "initdb"),
            ["--version"],
            { cwd: copy },
          );
          expect([initdb.exitCode, initdb.output.trim()]).toEqual([0, "initdb (PostgreSQL) 17.12"]);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    { runs: 3 },
  ),
  "starts-workerd-itself": property(
    { installed: Schema.Boolean },
    ({ installed }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const copy = yield* fs.makeTempDirectoryScoped({ prefix: "patched-copy-workerd-" });
          yield* workerdProject(fs, path, copy, installed);
          const failed = yield* offlineInstall({ root: copy, directory: copy }).pipe(
            Effect.match({ onSuccess: () => undefined, onFailure: (error) => error }),
          );
          if (!installed) {
            expect(failed).toMatchObject({ _tag: "PatchedCopyFailed", step: "linking workerd" });
            return;
          }
          expect(failed).toBeUndefined();
          const command = path.join(copy, "node_modules", ".bin", "workerd");
          expect(yield* fs.readFileString(command)).toBe("the program\n");
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    {
      runs: 1,
      regressions: {
        "the program is installed": { installed: true },
        "the program is missing": { installed: false },
      },
    },
  ),
});
