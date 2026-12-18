import { Effect, FileSystem, Path, Schema } from "effect";
import { failure, noCheck, type Recipe } from "../recipe.ts";
import { pins, productId } from "../targets.ts";
import { download, type NativePins, sha256 } from "./natives.ts";

const recipeFile = "ci/src/implementation/recipes/sources.ts";

export const gitSources = productId("git-sources");

const archivedLibcbor = "libcbor-0.11.0-1.src.tar.zst";
const dugiteVersion = "3.2.3";
const nativeVersion = "v2.53.0-4";
export const gitSourcesArchive = `executor-git-sources-dugite-${dugiteVersion}.tar.gz`;

const sources = [
  {
    name: "dugite-native",
    repository: "desktop/dugite-native",
    revision: "4098283a7ecb8a227b9d43580336c78a06f90e5d",
    sha256: "88ca6b778c3daac6c58bb760cd41099b1f348b07ef3d8daf551269a142bccb5f",
  },
  {
    name: "git",
    repository: "git/git",
    revision: "67ad42147a7acc2af6074753ebd03d904476118f",
    sha256: "89b73762be55037144c92eaf5d0657b644330770f66c584c1ba2e7b90b6218cf",
  },
  {
    name: "git-for-windows",
    repository: "git-for-windows/git",
    revision: "3a9e66c3d66bb6509be99fe21c3205f024c04568",
    sha256: "986f8017f5a5246fe1fef718e505404cc4cb3e7e4a8ea2fab4b65f5d31452679",
  },
  {
    name: "git-lfs",
    repository: "git-lfs/git-lfs",
    revision: "b84b33847fe6458f36ef521534dc0eac953cb379",
    sha256: "e1ef5ba4828fa632337be6a2c421a685432faec0405bf187f46a1459e82a9a62",
  },
];

const PackageVersion = Schema.Struct({ name: Schema.String, version: Schema.String });
const Archive = Schema.Struct({
  file: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9_.+~-]*$/u)),
  url: Schema.String,
  sha256: Schema.String,
});
const GitLfsModules = Schema.NonEmptyArray(
  Schema.Struct({
    ...Archive.fields,
    module: Schema.String,
    version: Schema.String,
    goSum: Schema.String,
  }),
);
const WindowsSources = Schema.Struct({
  binary: Schema.Struct({
    platform: Schema.Literal("win32-x64"),
    url: Schema.String,
    sha256: Schema.String,
    packages: Schema.NonEmptyArray(PackageVersion),
  }),
  sources: Schema.NonEmptyArray(
    Schema.Struct({ ...Archive.fields, packages: Schema.NonEmptyArray(PackageVersion) }),
  ),
});

export const reproducibleTar = [
  "--sort=name",
  `--mtime=@${pins.sourceDateEpoch}`,
  "--owner=0",
  "--group=0",
  "--numeric-owner",
  "--mode=u+rw,go+r,go-w",
  "--format=gnu",
] as const;

export const gitSourcesRecipe = (pinned: NativePins): Recipe => ({
  id: gitSources,
  target: "neutral",
  versioned: false,
  needsSigning: false,
  buildsOn: ["linux"],
  sources: [
    recipeFile,
    "scripts/releases/licenses/windows-git-sources.json",
    `scripts/releases/licenses/windows/${archivedLibcbor}`,
    "scripts/releases/licenses/git-lfs-sources.json",
    "scripts/releases/licenses/git-sources.md",
    "scripts/releases/licenses/git-lfs-notices.txt",
  ],
  needs: [],
  values: {
    dugite: dugiteVersion,
    windowsGit: pinned.git["win32-x64"]?.checksum ?? "unpinned",
  },
  outputs: () => [
    { path: gitSourcesArchive, role: "release-asset", kind: "file" },
    { path: `${gitSourcesArchive}.sha256`, role: "release-asset", kind: "file" },
  ],
  writesSourceTree: false,
  build: (context) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const licenses = path.join(context.root, "scripts/releases/licenses");
      if (
        Object.values(pinned.git).some(
          ({ url }) =>
            !url.startsWith(
              `https://github.com/desktop/dugite-native/releases/download/${nativeVersion}/`,
            ),
        )
      )
        return yield* context.fail(`dugite no longer pins dugite-native ${nativeVersion}`);
      const windows = Schema.decodeUnknownSync(Schema.fromJsonString(WindowsSources))(
        yield* fs.readFileString(path.join(licenses, "windows-git-sources.json")),
      );
      const binary = pinned.git[windows.binary.platform];
      if (binary?.url !== windows.binary.url || binary.checksum !== windows.binary.sha256)
        return yield* context.fail(
          "windows-git-sources.json does not describe dugite's Windows Git",
        );
      const inventory = new Map(
        windows.binary.packages.map(({ name, version }) => [name, version]),
      );
      const provided = windows.sources.flatMap(({ packages }) => packages);
      if (
        inventory.size !== windows.binary.packages.length ||
        provided.length !== inventory.size ||
        new Set(provided.map(({ name }) => name)).size !== inventory.size ||
        provided.some(({ name, version }) => inventory.get(name) !== version) ||
        new Set(windows.sources.map(({ file }) => file)).size !== windows.sources.length
      )
        return yield* context.fail(
          "windows-git-sources.json does not cover the Windows Git's packages",
        );
      const stage = path.join(context.scratch, "sources");
      yield* fs.makeDirectory(stage);
      const fetch = (source: typeof Archive.Type, directory: string) =>
        download(context, source.url, source.sha256).pipe(
          Effect.flatMap((bytes) => fs.writeFile(path.join(directory, source.file), bytes)),
        );
      yield* Effect.forEach(
        sources,
        (source) =>
          fetch(
            {
              file: `${source.name}.tar.gz`,
              url: `https://codeload.github.com/${source.repository}/tar.gz/${source.revision}`,
              sha256: source.sha256,
            },
            stage,
          ),
        { concurrency: 4, discard: true },
      );
      const windowsDir = path.join(stage, "windows");
      yield* fs.makeDirectory(windowsDir);
      yield* Effect.forEach(
        windows.sources,
        (source) => {
          if (source.file !== archivedLibcbor) return fetch(source, windowsDir);
          return Effect.gen(function* () {
            const bytes = yield* fs.readFile(path.join(licenses, "windows", archivedLibcbor));
            if (sha256(bytes) !== source.sha256)
              return yield* context.fail(`${archivedLibcbor} does not match its pinned SHA-256`);
            yield* fs.writeFile(path.join(windowsDir, archivedLibcbor), bytes);
          });
        },
        {
          concurrency: 6,
          discard: true,
        },
      );
      const gitLfsModules = Schema.decodeUnknownSync(Schema.fromJsonString(GitLfsModules))(
        yield* fs.readFileString(path.join(licenses, "git-lfs-sources.json")),
      );
      yield* fs.makeDirectory(path.join(stage, "git-lfs-modules"));
      yield* Effect.forEach(
        gitLfsModules,
        (source) => fetch(source, path.join(stage, "git-lfs-modules")),
        {
          concurrency: 6,
          discard: true,
        },
      );
      yield* fs.writeFileString(
        path.join(stage, "manifest.json"),
        JSON.stringify(
          { dugite: dugiteVersion, native: nativeVersion, sources, windows, gitLfsModules },
          null,
          2,
        ),
      );
      yield* fs.copyFile(path.join(licenses, "git-sources.md"), path.join(stage, "README.md"));
      yield* fs.copyFile(
        path.join(licenses, "git-lfs-notices.txt"),
        path.join(stage, "git-lfs-notices.txt"),
      );
      const tarball = path.join(context.scratch, "sources.tar");
      yield* context.run("tar", [...reproducibleTar, "-cf", tarball, "-C", stage, "."]);
      yield* context.run("gzip", ["-n", "-6", tarball]);
      yield* fs.rename(`${tarball}.gz`, path.join(context.out, gitSourcesArchive));
      const digest = (yield* context.capture("sha256sum", [gitSourcesArchive], {
        cwd: context.out,
      }))
        .trim()
        .split(/\s+/u)[0];
      yield* fs.writeFileString(
        path.join(context.out, `${gitSourcesArchive}.sha256`),
        `${digest}  ${gitSourcesArchive}\n`,
      );
    }).pipe(failure(context)),
  check: noCheck,
});
