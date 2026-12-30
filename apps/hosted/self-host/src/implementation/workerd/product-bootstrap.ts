import type { DurableObjectStorage } from "@cloudflare/workers-types";
import { Effect, Schema } from "effect";
import { PgliteFilesystem } from "./pglite-filesystem.ts";

export class ProductBootstrapFailed extends Schema.TaggedError<ProductBootstrapFailed>()(
  "ProductBootstrapFailed",
  { reason: Schema.Literals(["incomplete", "storage"]) },
) {}

const journalKey = "executor.postgres-migration.v1";
const Journal = Schema.Struct({
  version: Schema.Literal(1),
  phase: Schema.Literals(["copying", "initializing", "imported", "ready"]),
  files: Schema.Int,
  bytes: Schema.Int,
});

const failure = (reason: ProductBootstrapFailed["reason"]) =>
  new ProductBootstrapFailed({ reason });

const readJournal = (storage: DurableObjectStorage) =>
  Effect.tryPromise({
    try: () => storage.get<unknown>(journalKey),
    catch: () => failure("storage"),
  }).pipe(
    Effect.flatMap((saved) =>
      saved === undefined
        ? Effect.succeed(undefined)
        : Schema.decodeUnknownEffect(Journal)(saved).pipe(
            Effect.mapError(() => failure("storage")),
          ),
    ),
  );

export const prepareProductFilesystem = (storage: DurableObjectStorage) =>
  Effect.gen(function* () {
    const fs = new PgliteFilesystem(storage);
    const journal = yield* readJournal(storage);
    if (journal?.phase === "ready") return fs;
    if (journal?.phase === "copying" || journal?.phase === "imported")
      return yield* failure("incomplete");
    fs.resetBootstrap();
    yield* Effect.tryPromise({
      try: async () => {
        await storage.put(journalKey, { version: 1, phase: "initializing", files: 0, bytes: 0 });
        await storage.sync();
      },
      catch: () => failure("storage"),
    });
    return fs;
  });

export const completeProductBootstrap = (storage: DurableObjectStorage) =>
  Effect.gen(function* () {
    const journal = yield* readJournal(storage);
    if (journal === undefined) return yield* failure("storage");
    if (journal.phase === "ready") return;
    yield* Effect.tryPromise({
      try: async () => {
        await storage.sync();
        await storage.put(journalKey, { ...journal, phase: "ready" });
        await storage.sync();
      },
      catch: () => failure("storage"),
    });
  });
