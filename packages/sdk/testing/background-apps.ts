import { Effect, Layer, Redacted } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { Statement } from "effect/sql";
import { pgliteLayer } from "fumadb-effect/pglite";
import { AppSlug } from "../src/contracts/app-slug.ts";
import type { Executor, ResourceLifecycle } from "../src/contracts/executor.ts";
import type { OAuthOptions } from "../src/contracts/oauth.ts";
import {
  AccountId,
  AppCodeId,
  AppId,
  BuildId,
  OwnerId,
  ProviderId,
  VersionId,
} from "../src/contracts/shared.ts";
import { backgroundAccounts } from "../src/implementation/background-accounts.ts";
import { createExecutor } from "../src/implementation/create.ts";
import { database } from "../src/implementation/database.ts";
import { markdownRefusals } from "../src/implementation/markdown.ts";
import { memoryBlobStore } from "../src/implementation/memory-blobs.ts";
import { runtimeAdapter } from "../src/implementation/runtime.ts";
import { makeExecutorStorage, type ExecutorDatabase } from "../src/implementation/storage.ts";
import { memoryRepositories } from "../src/testing.ts";

export const backgroundApp = AppId.make("app_deployed");
export const undeployedApp = AppId.make("app_undeployed");
export const providers = {
  current: ProviderId.make("prv_current"),
  earlier: ProviderId.make("prv_earlier"),
};
export const versionOf = (app: AppId, version: "active" | "inactive") =>
  VersionId.make(`dpl_${app}_${version}`);
export const foreignVersion = VersionId.make("dpl_foreign");
export const pairedVersion = {
  one: VersionId.make("dpl_paired_one"),
  many: VersionId.make("dpl_paired_many"),
};
export const accountOf = (name: string) => AccountId.make(`acc_${name}`);

const definition = { name: "Desk", auth: { key: { type: "secrets", label: "Key", fields: {} } } };

export const backgroundApps = (input: {
  readonly owner: string;
  readonly storage: ExecutorDatabase;
  readonly oauth?: OAuthOptions;
  readonly hooks?: ResourceLifecycle;
}) =>
  Effect.gen(function* () {
    const { storage } = input;
    const owner = OwnerId.make(input.owner);
    const db = database(storage);
    const requirement = (scope: "app" | "user", cardinality: "one" | "many") => ({
      scope,
      provider: providers.current,
      definition,
      cardinality,
    });
    const deploy = (
      id: VersionId,
      code: AppCodeId,
      cardinality: "one" | "many",
      slots: Readonly<Record<string, "app" | "user">> = { team: "app", own: "user" },
    ) =>
      db.create("deployments", {
        id,
        code,
        owner,
        build: BuildId.make("bld_any"),
        requirements: {
          accounts: Object.fromEntries(
            Object.entries(slots).map(([slot, scope]) => [slot, requirement(scope, cardinality)]),
          ),
        },
        createdAt: new Date(0),
        sourceCommit: null,
        fileCount: 1,
      });
    for (const id of Object.values(providers)) yield* db.create("providers", { id, definition });
    yield* deploy(foreignVersion, AppCodeId.make("code_foreign"), "many");
    for (const app of [backgroundApp, undeployedApp]) {
      const code = AppCodeId.make(`code_${app}`);
      yield* deploy(versionOf(app, "active"), code, "many");
      yield* deploy(versionOf(app, "inactive"), code, "one");
      yield* db.create("apps", {
        id: app,
        code,
        repository: null,
        owner,
        name: app.replaceAll("_", "-"),
        activeDeployment: app === undeployedApp ? null : versionOf(app, "active"),
        copiedFrom: null,
        createdAt: new Date(0),
        slug: AppSlug.make(app.replaceAll("_", "-")),
      });
    }
    for (const cardinality of ["one", "many"] as const)
      yield* deploy(
        pairedVersion[cardinality],
        AppCodeId.make(`code_${backgroundApp}`),
        cardinality,
        { source: "app", destination: "app", mine: "user", yours: "user" },
      );
    const executor: Executor = yield* createExecutor({
      database: storage,
      secret: Redacted.make("0".repeat(64)),
      git: memoryRepositories(),
      markdown: markdownRefusals,
      blobs: memoryBlobStore(),
      runtime: runtimeAdapter({} as never),
      ...(input.oauth === undefined ? {} : { oauth: input.oauth }),
      ...(input.hooks === undefined ? {} : { hooks: input.hooks }),
    } as never);

    return {
      storage,
      db,
      executor,
      connect: (
        name: string,
        options: { readonly provider?: keyof typeof providers; readonly owner?: string } = {},
      ) =>
        db.create("accounts", {
          id: accountOf(name),
          owner: OwnerId.make(options.owner ?? owner),
          provider: providers[options.provider ?? "current"],
          method: "key",
          label: name,
          encryptedCredentials: new Uint8Array([1]),
          createdAt: new Date(0),
        }),
      disconnect: (name: string) =>
        db.deleteMany("accounts", { where: (b) => b("id", "=", accountOf(name)) }),
      chosen: (
        hooks: Pick<ResourceLifecycle, "appLinks" | "userLinks">,
        target: Partial<Parameters<typeof backgroundAccounts>[2]> = {},
      ) =>
        backgroundAccounts(db, hooks as ResourceLifecycle, {
          app: backgroundApp,
          actor: undefined,
          ...target,
        }),
    };
  });

export const openBackgroundStorage = Effect.gen(function* () {
  const storage = yield* makeExecutorStorage({ provider: "postgresql" });
  yield* storage.migrate;
  return storage;
});

export const backgroundCrypto = Layer.mergeAll(SecureRandom.layerWebCrypto, Digest.layerWebCrypto);
export const backgroundDatabase = Layer.mergeAll(pgliteLayer(), backgroundCrypto);

export const sharedBackgroundApps = (owner: string) =>
  Effect.gen(function* () {
    const services = yield* Layer.build(backgroundDatabase);
    return yield* openBackgroundStorage.pipe(
      Effect.flatMap((storage) => backgroundApps({ owner, storage })),
      Effect.provide(services),
    );
  });

export const statementsOf = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  Effect.suspend(() => {
    const sent: Array<string> = [];
    return work.pipe(
      Effect.provideService(Statement.CurrentTransformer, (statement) =>
        Effect.sync(() => {
          sent.push(statement.compile()[0].toLowerCase());
          return statement;
        }),
      ),
      Effect.map((value) => ({ value, sent })),
    );
  });
