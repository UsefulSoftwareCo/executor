import { AppId, AppNotDeployed, OwnerId, VersionId, type Executor } from "@executor-js/sdk/core";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, FileSystem, Option } from "effect";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { withKeptSource } from "../src/node/kept-source.ts";
import { localVersionStore, VersionStore, type KeptVersion } from "../src/node/version-store.ts";

const app = AppId.make("app_notes");

export const sourceReads = (
  deployed: ReadonlyArray<{ readonly id: string; readonly content: string }>,
) => {
  const kept = deployed.map(({ id, content }, index): KeptVersion => ({
    id,
    owner: "local",
    build: `bld_${id}`,
    sourceCommit: null,
    createdAt: index,
    files: [{ path: "index.ts", content }],
  }));
  const today = {
    get: () => Effect.succeed({ id: app, code: "code_notes", owner: "local" }),
    source: () => Effect.fail(new AppNotDeployed({ app })),
    versions: () => Effect.succeed([]),
  } as unknown as Executor["apps"];
  const reads = withKeptSource({
    apps: today,
    running: () => Effect.succeed(kept.at(-1)),
    versions: {
      record: () => Effect.void,
      list: () =>
        Effect.succeed(
          kept
            .toReversed()
            .map(({ files, ...version }) => ({ ...version, fileCount: files.length })),
        ),
      read: (_app, version) =>
        Effect.succeed(Option.fromUndefinedOr(kept.find(({ id }) => id === version))),
      size: () => Effect.succeedNone,
      forget: () => Effect.void,
    },
  });
  return {
    source: (version?: string, versionOwner = "local") =>
      reads
        .source({
          app,
          versionOwner: OwnerId.make(versionOwner),
          ...(version === undefined ? {} : { version: VersionId.make(version) }),
        })
        .pipe(
          Effect.map(({ id, files }) => ({
            id,
            content: files.flatMap((file) => ("content" in file ? [file.content] : []))[0],
          })),
        ),
    versions: (versionOwner = "local") =>
      Effect.map(reads.versions({ app, versionOwner: OwnerId.make(versionOwner) }), (listed) =>
        listed.map(({ id }) => id),
      ),
  };
};

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

export const keptFile = (bytes: number) =>
  Effect.gen(function* () {
    const content = Buffer.alloc(
      bytes,
      Uint8Array.from({ length: 251 }, (_, index) => 255 - index),
    ).toString("base64");
    const directory = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    return yield* Effect.gen(function* () {
      const store = yield* VersionStore;
      const recorded = store.record(app, {
        id: "dpl_clips",
        owner: "local",
        build: "bld_clips",
        sourceCommit: null,
        createdAt: 0,
        files: [
          { path: "index.ts", content: "export default {};\n" },
          {
            path: "package.json",
            content: JSON.stringify({ dependencies: { apps: "2.0.0" } }),
          },
          { path: "ui/public/clip.bin", content, encoding: "base64" },
        ],
      });
      const read = recorded.pipe(
        Effect.andThen(store.read(app, "dpl_clips")),
        Effect.map((version) => {
          const file = Option.getOrThrow(version).files.find(
            ({ path }) => path === "ui/public/clip.bin",
          );
          return file === undefined || "object" in file
            ? "missing"
            : `${"encoding" in file ? file.encoding : "text"}:${sha256(file.content)}`;
        }),
        Effect.catchCause(() => Effect.succeed("unreadable")),
      );
      return { wanted: `base64:${sha256(content)}`, read: yield* read };
    }).pipe(Effect.provide(localVersionStore(directory)));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie);

export const onBun = (sizes: ReadonlyArray<number>) =>
  Effect.promise(() => promisify(execFile)("bun", [import.meta.filename, sizes.join(",")])).pipe(
    Effect.map(({ stdout }) =>
      stdout
        .trim()
        .split("\n")
        .map((line): unknown => JSON.parse(line)),
    ),
  );

const sizes = process.argv[2];
if (sizes !== undefined && process.argv[1] === import.meta.filename)
  for (const bytes of sizes.split(","))
    process.stdout.write(`${JSON.stringify(await Effect.runPromise(keptFile(Number(bytes))))}\n`);
