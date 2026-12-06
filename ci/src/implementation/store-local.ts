import { Effect, FileSystem, Layer, Option, Path, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import type { ProductId, ProductKey } from "../contracts/products.ts";
import { ProductStore, StoredProduct, StoreFailed } from "../contracts/store.ts";

const StoredJson = Schema.fromJsonString(StoredProduct);
const SourceFilesJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));

export const copyTree = (from: string, to: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(path.dirname(to), { recursive: true }).pipe(Effect.orDie);
    const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
    const args =
      process.platform === "linux" ? ["-a", "--reflink=auto", from, to] : ["-Rp", from, to];
    const code = yield* processes.exitCode(
      ChildProcess.make("cp", args, { stdout: "inherit", stderr: "inherit" }),
    );
    if (code !== 0) return yield* Effect.die(new Error(`cp ${args.join(" ")} exited ${code}`));
  });

export const localStore = (directory: string) =>
  Layer.effect(
    ProductStore,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const services = yield* Effect.context<
        FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
      >();
      const slot = (id: ProductId) => path.join(directory, id.replace("@", "/"));
      const entry = (id: ProductId, key: ProductKey) => path.join(slot(id), key);
      const failed = (operation: StoreFailed["operation"], product: string) => (error: unknown) =>
        new StoreFailed({ operation, product, reason: String(error) });
      const readRecord = (file: string) =>
        fs.readFileString(file).pipe(Effect.flatMap(Schema.decodeUnknownEffect(StoredJson)));
      yield* fs.makeDirectory(path.join(directory, ".incoming"), { recursive: true });
      return {
        describe: `local directory ${directory}`,
        retries: Effect.succeed([]),
        lookup: (id, key) =>
          Effect.gen(function* () {
            const file = path.join(entry(id, key), "record.json");
            if (!(yield* fs.exists(file))) return Option.none();
            return Option.some(yield* readRecord(file));
          }).pipe(Effect.mapError(failed("lookup", id))),
        fetch: (id, key, destination) =>
          Effect.gen(function* () {
            yield* fs.makeDirectory(path.dirname(destination), { recursive: true });
            if (yield* fs.exists(destination)) yield* fs.remove(destination, { recursive: true });
            yield* copyTree(path.join(entry(id, key), "files"), destination);
          }).pipe(Effect.mapError(failed("fetch", id)), Effect.provideContext(services)),
        put: (record, files, sourceFiles) =>
          Effect.gen(function* () {
            const final = entry(record.id, record.key);
            if (yield* fs.exists(path.join(final, "record.json")))
              return yield* readRecord(path.join(final, "record.json"));
            const incoming = yield* fs.makeTempDirectory({
              directory: path.join(directory, ".incoming"),
            });
            yield* copyTree(files, path.join(incoming, "files"));
            yield* fs.writeFileString(
              path.join(incoming, "sources.json"),
              JSON.stringify(sourceFiles),
            );
            yield* fs.writeFileString(
              path.join(incoming, "record.json"),
              yield* Schema.encodeEffect(StoredJson)(record),
            );
            yield* fs.makeDirectory(slot(record.id), { recursive: true });
            yield* fs
              .rename(incoming, final)
              .pipe(Effect.catch(() => fs.remove(incoming, { recursive: true })));
            yield* fs.writeFileString(path.join(slot(record.id), "latest"), record.key);
            return record;
          }).pipe(Effect.mapError(failed("put", record.id)), Effect.provideContext(services)),
        sourceFiles: (id, key) =>
          Effect.gen(function* () {
            const file = path.join(entry(id, key), "sources.json");
            if (!(yield* fs.exists(file))) return {};
            return yield* fs
              .readFileString(file)
              .pipe(Effect.flatMap(Schema.decodeUnknownEffect(SourceFilesJson)));
          }).pipe(Effect.mapError(failed("history", id))),
        latest: (id) =>
          Effect.gen(function* () {
            const pointer = path.join(slot(id), "latest");
            if (!(yield* fs.exists(pointer))) return Option.none();
            const key = (yield* fs.readFileString(pointer)).trim();
            const file = path.join(slot(id), key, "record.json");
            if (!(yield* fs.exists(file))) return Option.none();
            return Option.some(yield* readRecord(file));
          }).pipe(Effect.mapError(failed("history", id))),
      };
    }),
  );
