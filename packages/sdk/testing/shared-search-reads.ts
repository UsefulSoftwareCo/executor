import { Effect, Layer, Redacted } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { Statement } from "effect/sql";
import { pgliteLayer } from "fumadb-effect/pglite";
import { AppSlug } from "../src/contracts/app-slug.ts";
import { CurrentActor, type Executor } from "../src/contracts/executor.ts";
import {
  AccountId,
  AppCodeId,
  AppId,
  BuildId,
  OwnerId,
  ProviderId,
  VersionId,
} from "../src/contracts/shared.ts";
import {
  PrefetchHost,
  SearchablePrefetch,
  type SearchablePrefetched,
} from "../src/contracts/tools.ts";
import { createExecutor } from "../src/implementation/create.ts";
import { database } from "../src/implementation/database.ts";
import { makeDeclarationCache } from "../src/implementation/declarations.ts";
import { markdownRefusals } from "../src/implementation/markdown.ts";
import { memoryBlobStore } from "../src/implementation/memory-blobs.ts";
import { runtimeAdapter } from "../src/implementation/runtime.ts";
import { makeExecutorStorage } from "../src/implementation/storage.ts";
import { memoryRepositories } from "../src/testing.ts";

export const maxApps = 6;
const owner = OwnerId.make("owner_acme");
const provider = ProviderId.make("prv_desk");
const definition = {
  name: "Desk",
  auth: { token: { type: "secrets", label: "Token", fields: {} } },
};

export interface SearchRead {
  readonly app: number;
  readonly version: "active" | "inactive";
  readonly account: "first" | "second";
  readonly actor: "ada" | "ben";
}

const targetOf = ({ app, version, account }: SearchRead) => ({
  app: AppId.make(`app_${app}`),
  version: VersionId.make(`dpl_${app}_${version}`),
  accounts: { app: {}, user: { desk: [AccountId.make(`acc_${account}`)] } },
});

export const sharedSearchReads = Effect.gen(function* () {
  const services = yield* Layer.build(
    Layer.mergeAll(pgliteLayer(), SecureRandom.layerWebCrypto, Digest.layerWebCrypto),
  );
  return yield* Effect.gen(function* () {
    const storage = yield* makeExecutorStorage({ provider: "postgresql" });
    yield* storage.migrate;
    const db = database(storage);
    yield* db.create("providers", { id: provider, definition });
    for (const name of ["first", "second"])
      yield* db.create("accounts", {
        id: AccountId.make(`acc_${name}`),
        owner,
        provider,
        method: "token",
        label: name,
        encryptedCredentials: new Uint8Array(),
        createdAt: new Date(0),
      });
    for (const index of Array.from({ length: maxApps }).keys()) {
      const code = AppCodeId.make(`code_${index}`);
      for (const version of ["inactive", "active"] as const)
        yield* db.create("deployments", {
          id: VersionId.make(`dpl_${index}_${version}`),
          code,
          owner,
          build: BuildId.make(`bld_${index}_${version}`),
          requirements: {
            accounts: { desk: { scope: "user", provider, definition, cardinality: "many" } },
          },
          createdAt: new Date(0),
          sourceCommit: null,
          fileCount: 1,
        });
      yield* db.create("apps", {
        id: AppId.make(`app_${index}`),
        code,
        repository: null,
        owner,
        name: `notes ${index}`,
        activeDeployment: VersionId.make(`dpl_${index}_active`),
        copiedFrom: null,
        createdAt: new Date(0),
        slug: AppSlug.make(`notes-${index}`),
      });
    }
    const memory = makeDeclarationCache();
    const build = createExecutor({
      database: storage,
      credentials: {
        encrypt: () => Effect.die("unused"),
        decrypt: () => Effect.succeed(Redacted.make({})),
      },
      git: memoryRepositories(),
      markdown: markdownRefusals,
      blobs: memoryBlobStore(),
      runtime: runtimeAdapter({
        inspect: () =>
          Effect.succeed({
            tools: [{ name: "find", description: "Find notes", inputSchema: { type: "object" } }],
            routers: [],
          }),
      } as never),
      cache: { memory },
    } as never).pipe(Effect.provide(services));
    const sdks: { readonly batching: Executor; readonly other: Executor } = {
      batching: yield* build,
      other: yield* build,
    };

    return {
      batch: (reads: ReadonlyArray<SearchRead>, actor: SearchRead["actor"]) =>
        sdks.batching[PrefetchHost]
          .searchable({ owner, targets: reads.map(targetOf) })
          .pipe(Effect.provideService(CurrentActor, actor)),
      ofAnotherOwner: (batch: SearchablePrefetched): SearchablePrefetched => ({
        ...batch,
        owner: OwnerId.make("owner_globex"),
      }),
      read: (sdk: keyof typeof sdks, read: SearchRead, batch?: SearchablePrefetched) =>
        Effect.gen(function* () {
          const statements: Array<string> = [];
          const answer = yield* sdks[sdk].tools.searchable(targetOf(read)).pipe(
            Effect.provideService(CurrentActor, read.actor),
            Effect.provideService(SearchablePrefetch, batch),
            Effect.provideService(Statement.CurrentTransformer, (statement) =>
              Effect.sync(() => {
                statements.push(statement.compile()[0]);
                return statement;
              }),
            ),
          );
          return { answer, statements };
        }),
    };
  }).pipe(Effect.provide(services));
});
