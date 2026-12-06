import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { Effect, Schema } from "effect";

export const completeMarker = ".complete";

export type DirectoryStore = {
  readonly exists: (path: string) => Effect.Effect<boolean>;
  readonly makeDirectory: (path: string) => Effect.Effect<void>;
  readonly writeFile: (path: string, content: string) => Effect.Effect<void>;
  readonly rename: (from: string, to: string) => Effect.Effect<"placed" | "occupied" | "missing">;
  readonly remove: (path: string) => Effect.Effect<void>;
};

const codeOf = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";

export const fileStore: DirectoryStore = {
  exists: (path) => Effect.sync(() => existsSync(path)),
  makeDirectory: (path) =>
    Effect.promise(() => mkdir(path, { recursive: true })).pipe(Effect.asVoid),
  writeFile: (path, content) => Effect.promise(() => writeFile(path, content)),
  rename: (from, to) =>
    Effect.promise(() =>
      rename(from, to).then(
        () => "placed" as const,
        (error: unknown) => {
          const code = codeOf(error);
          if (code === "ENOTEMPTY" || code === "EEXIST") return "occupied" as const;
          if (code === "ENOENT") return "missing" as const;
          throw error;
        },
      ),
    ),
  remove: (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
};

export class UnfinishedDirectory extends Schema.TaggedError<UnfinishedDirectory>()(
  "UnfinishedDirectory",
  { directory: Schema.String, message: Schema.String },
) {}

const settle = (
  store: DirectoryStore,
  staging: string,
  target: string,
): Effect.Effect<"built" | "reused", UnfinishedDirectory> =>
  Effect.gen(function* () {
    if ((yield* store.rename(staging, target)) === "placed") return "built" as const;
    if (yield* store.exists(join(target, completeMarker))) return "reused" as const;
    return yield* new UnfinishedDirectory({
      directory: target,
      message: `${target} exists but was never finished; only a finished build is ever moved there, so something else left it. Remove it and run again.`,
    });
  });

export const publishDirectoryIn = <E, R>(
  store: DirectoryStore,
  target: string,
  build: (directory: string) => Effect.Effect<void, E, R>,
): Effect.Effect<"built" | "reused", E | UnfinishedDirectory, R> =>
  Effect.gen(function* () {
    if (yield* store.exists(join(target, completeMarker))) return "reused" as const;
    const staging = join(
      dirname(target),
      `.${basename(target)}.building-${process.pid}-${randomUUID()}`,
    );
    return yield* Effect.acquireUseRelease(
      store.makeDirectory(staging),
      () =>
        Effect.gen(function* () {
          yield* build(staging);
          yield* store.writeFile(join(staging, completeMarker), "");
          return yield* settle(store, staging, target);
        }),
      () => store.remove(staging),
    );
  });

export const publishDirectory = <E, R>(
  target: string,
  build: (directory: string) => Effect.Effect<void, E, R>,
) => publishDirectoryIn(fileStore, target, build);
