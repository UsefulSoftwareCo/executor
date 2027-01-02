import { emptyDatabase } from "@executor-js/lab";
import { Effect, Layer } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { OwnerId } from "../src/contracts/shared.ts";
import { SourceError } from "../src/contracts/source.ts";
import { makeAppAuthoring } from "../src/implementation/app-authoring.ts";
import { database } from "../src/implementation/database.ts";
import { gitSourceStorage } from "../src/implementation/git-sources.ts";
import { hostCrypto } from "../src/implementation/host-crypto.ts";
import { recoverAppRepositories } from "../src/implementation/initial-source.ts";
import { memoryBlobStore } from "../src/implementation/memory-blobs.ts";
import { makeExecutorStorage } from "../src/implementation/storage.ts";
import { storedApp } from "../src/implementation/stored-apps.ts";
import { memoryRepositories } from "../src/testing.ts";

export const repositoryRecovery = Effect.gen(function* () {
  const storage = yield* makeExecutorStorage({ provider: "postgresql" });
  yield* storage.migrate;
  const db = database(storage);
  const blobs = memoryBlobStore();
  const git = memoryRepositories();
  const sources = gitSourceStorage(git);
  const authoring = makeAppAuthoring(db, sources, git, blobs, yield* hostCrypto);
  const create = (name: string) =>
    authoring.create({
      owner: OwnerId.make("local"),
      name,
      files: [{ path: "index.ts", content: "export {};" }],
    });
  const saved = yield* create("Saved");
  const refused = yield* create("Refused");
  const state = Effect.forEach([saved, refused], ({ id, code }) =>
    Effect.gen(function* () {
      const row = yield* storedApp(db, { app: id });
      return { repository: row.repository, committed: (yield* git.head(code, "main")) !== null };
    }),
  );
  const before = yield* state;
  let refusedCommit = false;
  yield* recoverAppRepositories({
    database: storage,
    blobs,
    sources: {
      ...sources,
      commit: (input) => {
        if (input.code !== refused.code) return sources.commit(input);
        refusedCommit = true;
        return Effect.fail(new SourceError({ reason: "git" }));
      },
    },
  });
  return { before, after: yield* state, code: saved.code, refusedCommit };
}).pipe(
  Effect.provide(
    Layer.mergeAll(emptyDatabase(), SecureRandom.layerWebCrypto, Digest.layerWebCrypto),
  ),
);
