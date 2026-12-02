import { createHash } from "node:crypto";
import { Effect, FileSystem, Option, Path, Schema } from "effect";
import { HttpClient } from "effect/http";
import type { PlatformTarget } from "../../contracts/products.ts";
import { failure, noCheck, type BuildContext, type Recipe, type Tools } from "../recipe.ts";
import { pins, productId, target as targetOf, targets, type Target } from "../targets.ts";
import { keptGit } from "./runtime.ts";
import { describeNative, identify, matchesTarget } from "../binaries.ts";

const recipeFile = "ci/src/implementation/recipes/natives.ts";

export const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export const download = (context: BuildContext, url: string, expected: string) =>
  Effect.gen(function* () {
    const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk);
    const response = yield* client.get(url);
    const bytes = new Uint8Array(yield* response.arrayBuffer);
    const actual = sha256(bytes);
    if (actual !== expected)
      return yield* context.fail(`${url} has SHA-256 ${actual}, not the pinned ${expected}`);
    return bytes;
  }).pipe(failure(context));

export const bunRuntime = (name: PlatformTarget) => productId("bun-runtime", name);
export const nodeDist = (name: PlatformTarget) => productId("node-dist", name);
export const bundledGit = (name: PlatformTarget) => productId("bundled-git", name);

const Pins = Schema.Record(Schema.String, Schema.String);

export const readNativePins = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const bun: Record<string, string> = {};
    for (const line of (yield* fs.readFileString(
      path.join(root, "scripts/releases/bun-runtime/SHA256SUMS"),
    )).split("\n")) {
      const [digest, name] = line.trim().split(/\s+/u);
      if (digest !== undefined && name !== undefined) bun[name] = digest;
    }
    const embedded = Schema.decodeUnknownSync(
      Schema.fromJsonString(
        Schema.Record(
          Schema.String,
          Schema.Struct({ url: Schema.String, checksum: Schema.String }),
        ),
      ),
    )(yield* fs.readFileString(path.join(root, "node_modules/dugite/script/embedded-git.json")));
    return { bun: Schema.decodeUnknownSync(Pins)(bun), git: embedded };
  });

export type NativePins = Effect.Success<ReturnType<typeof readNativePins>>;

const bunRuntimeRecipe = (pinned: NativePins, target: Target): Recipe => {
  const file = `${pins.bunRuntimeRelease}/${target.bun}`;
  const digest = pinned.bun[file];
  return {
    id: bunRuntime(target.name),
    target: target.name,
    versioned: false,
    needsSigning: false,
    buildsOn: ["linux", "darwin"],
    sources: [],
    needs: [],
    values: { release: pins.bunRuntimeRelease, file: target.bun, sha256: digest ?? "unpinned" },
    outputs: () => [{ path: target.bun, role: "intermediate", kind: "file" }],
    writesSourceTree: false,
    build: (context) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        if (digest === undefined)
          return yield* context.fail(
            `${file} has no digest in scripts/releases/bun-runtime/SHA256SUMS`,
          );
        yield* context.run("gh", [
          "release",
          "download",
          pins.bunRuntimeRelease,
          "--repo",
          "UsefulSoftwareCo/executor-next",
          "--pattern",
          target.bun,
          "--dir",
          context.scratch,
        ]);
        const bytes = yield* fs.readFile(path.join(context.scratch, target.bun));
        if (sha256(bytes) !== digest)
          return yield* context.fail(`${file} does not match its pinned digest ${digest}`);
        yield* fs.writeFile(path.join(context.out, target.bun), bytes);
        yield* fs.chmod(path.join(context.out, target.bun), 0o755);
      }).pipe(failure(context)),
    check: noCheck,
  };
};

const nodeArchive = (target: Target) =>
  `node-v${pins.node}-${target.node}.${target.platform === "win32" ? "zip" : "tar.gz"}`;

const nodeRecipe = (target: Target): Recipe => ({
  id: nodeDist(target.name),
  target: target.name,
  versioned: false,
  needsSigning: false,
  buildsOn: ["linux", "darwin"],
  sources: [recipeFile],
  needs: [],
  values: { node: pins.node, archive: nodeArchive(target) },
  outputs: () => [{ path: "node", role: "intermediate", kind: "tree" }],
  writesSourceTree: false,
  build: (context) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk);
      const origin = `https://nodejs.org/dist/v${pins.node}`;
      const sums = yield* client
        .get(`${origin}/SHASUMS256.txt`)
        .pipe(Effect.flatMap((response) => response.text));
      const archive = nodeArchive(target);
      const expected = sums
        .split("\n")
        .map((line) => line.trim().split(/\s+/u))
        .find(([, name]) => name === archive)?.[0];
      if (expected === undefined)
        return yield* context.fail(`SHASUMS256.txt does not list ${archive}`);
      const bytes = yield* download(context, `${origin}/${archive}`, expected);
      yield* fs.writeFile(path.join(context.scratch, archive), bytes);
      const distribution = archive.replace(/\.(zip|tar\.gz)$/u, "");
      const windows = target.platform === "win32";
      const executable = windows ? "node.exe" : "bin/node";
      yield* context.run(
        windows ? "unzip" : "tar",
        windows
          ? ["-q", archive, `${distribution}/${executable}`, `${distribution}/LICENSE`]
          : ["-xzf", archive, `${distribution}/${executable}`, `${distribution}/LICENSE`],
        { cwd: context.scratch },
      );
      const destination = path.join(context.out, "node");
      yield* fs.makeDirectory(destination);
      yield* fs.copyFile(
        path.join(context.scratch, distribution, executable),
        path.join(destination, windows ? "node.exe" : "node"),
      );
      yield* fs.chmod(path.join(destination, windows ? "node.exe" : "node"), 0o755);
      yield* fs.copyFile(
        path.join(context.scratch, distribution, "LICENSE"),
        path.join(destination, "LICENSE"),
      );
    }).pipe(failure(context)),
  check: (context) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const node = path.join(
        context.files,
        "node",
        target.platform === "win32" ? "node.exe" : "node",
      );
      return yield* binaryFacts(context, node, target);
    }),
});

const windowsGit = {
  gitHash: "987381598c5cc4e7b6d7fb2c6b82e5d072dc47cce3d9d64ffb097352fee708c8",
  helperHash: "0a9ee3fe066386ecafed969c3cf3b55239283302ada9962eeceb83e77fa8cbfa",
  archiveUrl:
    "https://github.com/git-for-windows/git/releases/download/v2.53.0.windows.4/mingw-w64-x86_64-git-2.52.0.1-1-any.pkg.tar.xz",
  archiveHash: "3bdf3b1059dfc740d2f28945767924b04363e52df43e6f9413ce00908c79bf77",
  helper: "mingw64/libexec/git-core/git-http-backend.exe",
} as const;

const pruneGit = (directory: string, target: Target) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const kept = keptGit(target.platform);
    const prune = (current: string): Effect.Effect<boolean, never, FileSystem.FileSystem> =>
      Effect.gen(function* () {
        let empty = true;
        for (const name of (yield* fs.readDirectory(current)).toSorted()) {
          const file = path.join(current, name);
          const relative = path.relative(directory, file).split(path.sep).join("/");
          const link = yield* fs.readLink(file).pipe(Effect.option);
          const info = Option.isSome(link) ? undefined : yield* fs.stat(file);
          if (info?.type === "Directory") {
            if (yield* prune(file)) yield* fs.remove(file, { recursive: true });
            else empty = false;
          } else if (
            kept.some((pattern) => pattern.test(relative)) ||
            (Option.isSome(link) && link.value === "git")
          )
            empty = false;
          else yield* fs.remove(file);
        }
        return empty;
      }).pipe(Effect.orDie);
    yield* prune(directory);
  });

const gitRecipe = (pinned: NativePins, target: Target): Recipe => {
  const source = pinned.git[target.name];
  return {
    id: bundledGit(target.name),
    target: target.name,
    versioned: false,
    needsSigning: false,
    buildsOn: ["linux", "darwin"],
    sources: [recipeFile, "ci/src/implementation/recipes/runtime.ts"],
    needs: [],
    values: {
      url: source?.url ?? "unpinned",
      sha256: source?.checksum ?? "unpinned",
      ...(target.platform === "win32"
        ? { httpBackend: windowsGit.helperHash, httpBackendArchive: windowsGit.archiveHash }
        : {}),
    },
    outputs: () => [{ path: "git", role: "intermediate", kind: "tree" }],
    writesSourceTree: false,
    build: (context) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        if (source === undefined)
          return yield* context.fail(`dugite pins no Git for ${target.name}`);
        const bytes = yield* download(context, source.url, source.checksum);
        const archive = path.join(context.scratch, "git.tar.gz");
        yield* fs.writeFile(archive, bytes);
        const git = path.join(context.out, "git");
        yield* fs.makeDirectory(git);
        yield* context
          .run("tar", ["-xzf", archive, "-C", git])
          .pipe(Effect.mapError((error) => context.fail(error.reason)));
        if (target.platform === "win32") {
          if (
            sha256(yield* fs.readFile(path.join(git, "mingw64/bin/git.exe"))) !== windowsGit.gitHash
          )
            return yield* context.fail(
              "The Windows Git is not the version the HTTP backend matches",
            );
          const packaged = yield* download(context, windowsGit.archiveUrl, windowsGit.archiveHash);
          yield* fs.writeFile(path.join(context.scratch, "git-package.tar.xz"), packaged);
          yield* context.run("tar", ["-xf", "git-package.tar.xz", windowsGit.helper], {
            cwd: context.scratch,
          });
          const helper = yield* fs.readFile(path.join(context.scratch, windowsGit.helper));
          if (sha256(helper) !== windowsGit.helperHash)
            return yield* context.fail("git-http-backend.exe does not match its pinned digest");
          yield* fs.makeDirectory(path.dirname(path.join(git, windowsGit.helper)), {
            recursive: true,
          });
          yield* fs.writeFile(path.join(git, windowsGit.helper), helper);
        }
        yield* pruneGit(git, target);
      }).pipe(failure(context)),
    check: (context) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const executable = path.join(
          context.files,
          "git",
          target.platform === "win32" ? "cmd/git.exe" : "bin/git",
        );
        return yield* binaryFacts(context, executable, target);
      }),
  };
};

export const binaryFacts = (tools: Tools, file: string, target: Target) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const head = yield* Effect.scoped(
      Effect.flatMap(fs.open(file), (handle) => handle.readAlloc(4096)),
    );
    const native = Option.isSome(head) ? identify(head.value) : undefined;
    if (native === undefined) return yield* tools.fail(`${file} is not an executable`);
    if (!matchesTarget(native, target))
      return yield* tools.fail(
        `${file} is ${describeNative(native)}, not a ${target.name} executable`,
      );
    return { [file.split(/[\\/]/u).slice(-2).join("/")]: describeNative(native) };
  }).pipe(failure(tools));

export const nativeRecipes = (pinned: NativePins): ReadonlyArray<Recipe> =>
  targets.flatMap((target) => [
    bunRuntimeRecipe(pinned, target),
    nodeRecipe(target),
    gitRecipe(pinned, target),
  ]);

export const targetFor = targetOf;
