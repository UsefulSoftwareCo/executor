import { expect } from "@effect/vitest";
import { property, settled, tests } from "@executor-js/lab";
import { Effect, Exit, FileSystem, Path, Schema, Scope } from "effect";
import { NodeServices } from "@effect/platform-node";
import {
  checkMemoryRoot,
  memoryDirectory,
  memoryFilesystemType,
  MemoryStorageRefused,
  storageInMemory,
  storagePlace,
} from "../src/implementation/memory-storage.ts";
import declarations from "./memory-storage.verifies.ts";

const Name = Schema.Literals(["a", "b", "c.sqlite", "c.sqlite-wal", ".dot"]);
const Byte = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 255 }));
const ext4 = 0xef53;

tests(declarations, {
  "on-linux-in-memory-or-refused": property(
    {
      platform: Schema.Literals(["linux", "darwin", "win32"]),
      type: Schema.Literals([memoryFilesystemType, ext4]),
      freeMb: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 64 })),
      needMb: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 64 })),
    },
    ({ platform, type, freeMb, needMb }) =>
      Effect.gen(function* () {
        expect(storagePlace(platform)).toBe(platform === "linux" ? "memory" : "in-place");
        const checked = yield* settled(
          checkMemoryRoot({
            product: "self-host",
            root: "/dev/shm",
            needMb,
            inspect: () => Effect.succeed({ type, sizeMb: 64, freeMb }),
          }),
        );
        if (type !== memoryFilesystemType) {
          expect(checked).toBeInstanceOf(MemoryStorageRefused);
          expect(String(checked)).toContain("/dev/shm is a filesystem of type 0xef53");
        } else if (freeMb < needMb) {
          expect(checked).toBeInstanceOf(MemoryStorageRefused);
          expect(String(checked)).toContain(
            `/dev/shm has ${freeMb} MB free, and one instance's storage needs up to ${needMb} MB`,
          );
        } else expect(checked).toBeUndefined();
      }),
  ),
  "holds-what-it-held-and-leaves-nothing": property(
    {
      files: Schema.Array(
        Schema.Struct({
          path: Schema.Array(Name).check(Schema.isBetweenLength(1, 3)),
          bytes: Schema.Array(Byte),
        }),
      ).check(Schema.isBetweenLength(0, 6)),
      existing: Schema.Boolean,
      held: Schema.Literals(["moved", "mounted"]),
    },
    ({ files, existing, held }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const instance = yield* fs.makeTempDirectoryScoped({
            prefix: "memory-storage-instance-",
          });
          const root = yield* fs.makeTempDirectoryScoped({ prefix: "memory-storage-root-" });
          const storage = path.join(instance, "local");
          const written = new Map<string, Uint8Array>();
          const write = (base: string) =>
            Effect.gen(function* () {
              for (const file of files) {
                const relative = path.join(...file.path.slice(0, -1), `${file.path.at(-1)}.f`);
                if (
                  [...written.keys()].some(
                    (other) =>
                      `${relative}/`.startsWith(`${other}/`) ||
                      `${other}/`.startsWith(`${relative}/`),
                  )
                )
                  continue;
                yield* fs.makeDirectory(path.dirname(path.join(base, relative)), {
                  recursive: true,
                });
                const bytes = Uint8Array.from(file.bytes);
                yield* fs.writeFile(path.join(base, relative), bytes);
                written.set(relative, bytes);
              }
            });
          const check = {
            product: "Cloud",
            root,
            needMb: 1,
            inspect: () => Effect.succeed({ type: memoryFilesystemType, sizeMb: 1, freeMb: 1 }),
            prefix: "instance-",
          };
          const placed = yield* Scope.make();
          const cleared: Array<ReadonlyArray<string>> = [];
          const inMemory =
            held === "moved"
              ? yield* Effect.gen(function* () {
                  if (existing) {
                    yield* fs.makeDirectory(storage);
                    yield* write(storage);
                  }
                  const memory = yield* storageInMemory({ ...check, storage }).pipe(
                    Scope.provide(placed),
                  );
                  expect(yield* fs.readLink(storage)).toBe(memory);
                  return memory;
                })
              : yield* Effect.gen(function* () {
                  const memory = yield* memoryDirectory({
                    ...check,
                    clear: (directory) =>
                      fs.readDirectory(directory, { recursive: true }).pipe(
                        Effect.map((entries) => void cleared.push(entries)),
                        Effect.orDie,
                      ),
                  }).pipe(Scope.provide(placed));
                  yield* write(memory);
                  return memory;
                });
          expect(path.dirname(inMemory)).toBe(root);
          expect(yield* fs.readDirectory(inMemory, { recursive: true })).toEqual(
            expect.arrayContaining([...written.keys()]),
          );
          for (const [relative, bytes] of written)
            expect(Uint8Array.from(yield* fs.readFile(path.join(inMemory, relative)))).toEqual(
              bytes,
            );
          yield* Scope.close(placed, Exit.void);
          expect(yield* fs.readDirectory(root)).toEqual([]);
          expect(yield* fs.readDirectory(instance)).toEqual([]);
          if (held === "mounted") {
            expect(cleared).toHaveLength(1);
            expect(cleared[0]).toEqual(expect.arrayContaining([...written.keys()]));
          }
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  ),
});
