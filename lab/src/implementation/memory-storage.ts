import { statfs } from "node:fs/promises";
import { join } from "node:path";
import { Effect, FileSystem, Schema } from "effect";

// external: workerd syncs its storage on the one thread that answers every request, and on Linux ext4 a sync waits for the journal to write every process's dirty data first, so on a busy disk one sync holds the instance for seconds; macOS syncs do not wait on a journal.
export type StoragePlace = "memory" | "in-place";

export const storagePlace = (platform: NodeJS.Platform): StoragePlace =>
  platform === "linux" ? "memory" : "in-place";

export const linuxMemoryRoot = "/dev/shm";

export const memoryFilesystemType = 0x01021994;

export interface MemoryRoot {
  readonly type: number;
  readonly sizeMb: number;
  readonly freeMb: number;
}

export class MemoryStorageRefused extends Schema.TaggedError<MemoryStorageRefused>()(
  "MemoryStorageRefused",
  { product: Schema.String, root: Schema.String, detail: Schema.String },
) {
  override get message() {
    return `On Linux ${this.product}'s runtime storage goes on a memory filesystem, and ${this.root} ${this.detail}`;
  }
}

export const inspectMemoryRoot = (root: string) =>
  Effect.tryPromise({
    try: async (): Promise<MemoryRoot> => {
      const found = await statfs(root);
      const mb = (blocks: number) => Math.floor((blocks * found.bsize) / 1048576);
      return { type: found.type, sizeMb: mb(found.blocks), freeMb: mb(found.bavail) };
    },
    catch: (cause) => (cause instanceof Error ? cause.message : String(cause)),
  });

export interface MemoryRootCheck {
  readonly product: string;
  readonly root: string;
  readonly needMb: number;
  readonly inspect: (root: string) => Effect.Effect<MemoryRoot, string>;
}

export const checkMemoryRoot = (check: MemoryRootCheck) =>
  Effect.gen(function* () {
    const refuse = (detail: string) =>
      new MemoryStorageRefused({ product: check.product, root: check.root, detail });
    const found = yield* check
      .inspect(check.root)
      .pipe(Effect.mapError((cause) => refuse(`could not be read: ${cause}`)));
    if (found.type !== memoryFilesystemType)
      return yield* refuse(
        `is a filesystem of type 0x${found.type.toString(16)}, not a memory filesystem (tmpfs, 0x${memoryFilesystemType.toString(16)})`,
      );
    if (found.freeMb < check.needMb)
      return yield* refuse(
        `has ${found.freeMb} MB free, and one instance's storage needs up to ${check.needMb} MB`,
      );
  });

export const describeMemoryStorage = (directory: string) =>
  inspectMemoryRoot(directory).pipe(
    Effect.map(
      (found) =>
        `runtime storage on the memory filesystem at ${directory}: type 0x${found.type.toString(16)}, ${found.sizeMb} MB, ${found.freeMb} MB free`,
    ),
    Effect.orElseSucceed(() => `runtime storage on the memory filesystem at ${directory}`),
  );

export const memoryDirectory = <R = never>(
  check: MemoryRootCheck & {
    readonly prefix: string;
    readonly clear?: (directory: string) => Effect.Effect<void, never, R>;
  },
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* checkMemoryRoot(check);
    return yield* Effect.acquireRelease(
      fs.makeTempDirectory({ directory: check.root, prefix: check.prefix }).pipe(
        Effect.mapError(
          (error) =>
            new MemoryStorageRefused({
              product: check.product,
              root: check.root,
              detail: `would not take a directory: ${error.message}`,
            }),
        ),
      ),
      (directory) =>
        (check.clear?.(directory) ?? Effect.void).pipe(
          Effect.andThen(fs.remove(directory, { recursive: true, force: true })),
          Effect.ignore,
        ),
    );
  });

export const storageInMemory = (
  check: MemoryRootCheck & { readonly storage: string; readonly prefix: string },
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const memory = yield* memoryDirectory(check);
    yield* Effect.addFinalizer(() => fs.remove(check.storage, { force: true }).pipe(Effect.ignore));
    yield* Effect.gen(function* () {
      if (yield* fs.exists(check.storage)) {
        for (const entry of yield* fs.readDirectory(check.storage))
          yield* fs.copy(join(check.storage, entry), join(memory, entry));
        yield* fs.remove(check.storage, { recursive: true });
      }
      yield* fs.symlink(memory, check.storage);
    }).pipe(
      Effect.mapError(
        (error) =>
          new MemoryStorageRefused({
            product: check.product,
            root: check.root,
            detail: `took a directory, but the storage at ${check.storage} could not move there: ${error.message}`,
          }),
      ),
    );
    return memory;
  });
