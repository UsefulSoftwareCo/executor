import { emptyDatabase } from "@executor-js/lab";
import { Deferred, Effect, Fiber, Layer, Redacted } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { Statement } from "effect/sql";
import { HostDeclarationInvalid } from "apps/contracts";
import { AppSlug } from "../src/contracts/app-slug.ts";
import type { BlobStorage } from "../src/contracts/blobs.ts";
import type { DeclarationCache } from "../src/contracts/declarations.ts";
import type { ResourceLifecycle } from "../src/contracts/executor.ts";
import {
  AccountId,
  AppCodeId,
  AppId,
  BuildId,
  OwnerId,
  ProviderId,
  StorageError,
  VersionId,
} from "../src/contracts/shared.ts";
import { SourceError } from "../src/contracts/source.ts";
import { RetainedWorkerBuild } from "../src/contracts/worker-build.ts";
import { createExecutor } from "../src/implementation/create.ts";
import { database } from "../src/implementation/database.ts";
import { makeDeclarationCache } from "../src/implementation/declarations.ts";
import { markdownRefusals } from "../src/implementation/markdown.ts";
import { memoryBlobStore } from "../src/implementation/memory-blobs.ts";
import { runtimeAdapter } from "../src/implementation/runtime.ts";
import { leaveOutSkills } from "../src/implementation/skill-source.ts";
import { SourceAdmission } from "../src/implementation/source-room.ts";
import { makeExecutorStorage } from "../src/implementation/storage.ts";
import { writeVersionSource } from "../src/implementation/version-source.ts";
import {
  serverFilesModule,
  serverFilesSource,
  withUnpackedFiles,
} from "../src/implementation/worker-bridge.ts";
import { buildKey, encodeJson } from "../src/implementation/worker-build-storage.ts";
import { memoryRepositories } from "../src/testing.ts";

const owners = { acme: OwnerId.make("owner_acme"), globex: OwnerId.make("owner_globex") };
const apps = {
  served: { id: AppId.make("app_served"), owner: owners.acme },
  packaged: { id: AppId.make("app_packaged"), owner: owners.acme },
  rival: { id: AppId.make("app_rival"), owner: owners.globex },
};
const provider = ProviderId.make("prv_desk");
const definition = {
  name: "Desk",
  auth: { token: { type: "secrets", label: "Token", fields: {} } },
};
const account = AccountId.make("acc_desk");
const versionId = (app: keyof typeof apps, version: "active" | "inactive") =>
  VersionId.make(`dpl_${app}_${version}`);

const turns = Effect.forEach(Array.from({ length: 20 }), () => Effect.yieldNow, { discard: true });

export const ways = ["list", "bundle", "read", "open"] as const;
export const deploys = [
  "a deploy that kept files in the entry",
  "an earlier deploy",
  "a deploy today",
] as const;
export interface SkillRead {
  readonly way: (typeof ways)[number];
  readonly app: "served" | "packaged";
  readonly version: "unnamed" | "active" | "inactive" | "of another app";
  readonly account: boolean;
}

export const skillReads = Effect.gen(function* () {
  const services = yield* Layer.build(
    Layer.mergeAll(emptyDatabase(), SecureRandom.layerWebCrypto, Digest.layerWebCrypto),
  );
  return yield* Effect.gen(function* () {
    const storage = yield* makeExecutorStorage({ provider: "postgresql" });
    yield* storage.migrate;
    const db = database(storage);
    const blobs = memoryBlobStore();
    yield* db.create("providers", { id: provider, definition });
    yield* db.create("accounts", {
      id: account,
      owner: owners.acme,
      provider,
      method: "token",
      label: "Desk",
      encryptedCredentials: new Uint8Array(),
      createdAt: new Date(0),
    });
    for (const name of ["served", "packaged", "rival"] as const) {
      const { id, owner } = apps[name];
      const code = AppCodeId.make(`code_${name}`);
      for (const version of ["inactive", "active"] as const) {
        const deployment = versionId(name, version);
        yield* db.create("deployments", {
          id: deployment,
          code,
          owner,
          build: BuildId.make(`bld_${deployment}`),
          requirements: {
            accounts: { desk: { scope: "user", provider, definition, cardinality: "many" } },
            ...(name === "packaged" ? {} : { capabilities: { skills: true } }),
          },
          createdAt: new Date(0),
          sourceCommit: null,
          fileCount: 1,
        });
        yield* writeVersionSource(blobs, deployment, [
          { path: "index.ts", content: "export default {};" },
          {
            path: "skills/guide/SKILL.md",
            content: `---\nname: guide\ndescription: ${deployment}\n---\n`,
          },
        ] as never);
      }
      yield* db.create("apps", {
        id,
        code,
        repository: null,
        owner,
        name,
        activeDeployment: versionId(name, "active"),
        copiedFrom: null,
        createdAt: new Date(0),
        slug: AppSlug.make(name),
      });
    }

    const catalog = (guide: string) => ({
      dynamic: false,
      skills: [
        { name: "guide", description: guide, files: [{ path: "SKILL.md", content: guide }] },
      ],
    });

    return (
      setup: {
        readonly held?: "stored" | "shared";
        readonly refused?: {
          readonly guide: string;
          readonly apps: string;
          readonly packedBy: (typeof deploys)[number];
          readonly room: boolean;
        };
      } = {},
    ) =>
      Effect.gen(function* () {
        if (setup.refused !== undefined) {
          const version = versionId("served", "active");
          const files = [
            { path: "index.ts", content: "export default {};" },
            {
              path: "package.json",
              content: JSON.stringify({ dependencies: { apps: setup.refused.apps } }),
            },
            { path: "skills/guide/SKILL.md", content: setup.refused.guide },
            {
              path: "skills/intro/SKILL.md",
              content: "---\nname: intro\ndescription: Works.\n---\n",
            },
          ] as never;
          yield* writeVersionSource(blobs, version, files);
          const { unpacked } = yield* leaveOutSkills(files);
          yield* blobs.put(
            yield* buildKey(BuildId.make(`bld_${version}`)),
            yield* encodeJson(RetainedWorkerBuild, {
              format: 2,
              ...withUnpackedFiles(
                {
                  mainModule: "index.js",
                  modules:
                    setup.refused.packedBy === "a deploy that kept files in the entry"
                      ? { "index.js": `const files = ${JSON.stringify(files)};` }
                      : { [serverFilesModule]: serverFilesSource(files) },
                },
                files,
                setup.refused.packedBy === "a deploy today" ? unpacked : [],
              ),
              framework: { version: setup.refused.apps, sha256: "0".repeat(64) },
              database: false,
              protocol: 1,
            }),
          );
        }
        const events: Array<string> = [];
        const loading = yield* Deferred.make<void>();
        const answer = yield* Deferred.make<void>();
        const joining = yield* Deferred.make<void>();
        let revoked = false;
        let lookups = 0;
        const memory = makeDeclarationCache();
        const load = <A>(value: () => A) =>
          Deferred.succeed(loading, undefined).pipe(
            Effect.andThen(Deferred.await(answer)),
            Effect.andThen(
              Effect.sync(() => {
                events.push("loaded");
                return value();
              }),
            ),
          );
        if (setup.held === undefined) yield* Deferred.succeed(answer, undefined);
        const executor = yield* createExecutor({
          database: storage,
          credentials: {
            encrypt: () => Effect.die("unused"),
            decrypt: () => Effect.succeed(Redacted.make({})),
          },
          git: memoryRepositories(),
          markdown: markdownRefusals,
          blobs: {
            ...blobs,
            get: (key) => {
              if (key.endsWith("/worker.json")) events.push("read the build");
              return blobs.get(key);
            },
          } satisfies BlobStorage,
          runtime: runtimeAdapter({
            skills: ({ build }: { readonly build: string }) =>
              setup.refused === undefined
                ? load(() => catalog(build.slice("bld_".length)))
                : Effect.fail(new HostDeclarationInvalid()),
          } as never),
          cache: {
            memory: {
              ...memory,
              get: (key) =>
                Effect.tap(memory.get(key), () => {
                  lookups += 1;
                  return lookups === 2 ? Deferred.succeed(joining, undefined) : Effect.void;
                }),
            } satisfies DeclarationCache,
            ...(setup.held !== "stored"
              ? {}
              : {
                  durable: {
                    get: () =>
                      load(() => ({
                        at: 0,
                        json: JSON.stringify(catalog("stored")),
                      })),
                    changed: () => Effect.succeed(undefined),
                    set: () => Effect.void,
                  },
                }),
          },
          hooks: {
            appResolving: (app, accounts) =>
              Effect.suspend(() => {
                events.push(`checked ${app.id} for ${app.owner}`);
                return revoked
                  ? Effect.fail(new StorageError())
                  : Effect.succeed(new Set(accounts.map(({ id }) => id)));
              }),
          } as Partial<ResourceLifecycle>,
        } as never).pipe(Effect.provide(services));

        const read = (input: SkillRead, owner: keyof typeof owners = "acme") => {
          const target = {
            app: apps[input.app].id,
            owner: owners[owner],
            accounts: { app: {}, user: { desk: input.account ? [account] : [] } },
            ...(input.version === "unnamed"
              ? {}
              : {
                  version:
                    input.version === "of another app"
                      ? versionId("rival", "active")
                      : versionId(input.app, input.version),
                }),
          };
          const { skills } = executor;
          if (input.way === "open")
            return skills
              .open(target as never, ({ skills: [first] }) =>
                first === undefined ? undefined : { name: first.name, file: "SKILL.md" },
              )
              .pipe(Effect.map((page) => ({ version: page?.version, guide: page?.description })));
          return input.way === "read"
            ? skills
                .read({ ...target, name: "guide" } as never)
                .pipe(Effect.map(({ version, description }) => ({ version, guide: description })))
            : skills[input.way](target as never).pipe(
                Effect.map((found) => ({
                  version: found.version,
                  guide: found.skills[0]?.description,
                })),
              );
        };
        const refused = setup.refused;
        return {
          events,
          read: (...input: Parameters<typeof read>) =>
            read(...input).pipe(
              Effect.provideService(SourceAdmission, () =>
                refused?.room === false
                  ? Effect.fail(new SourceError({ reason: "busy" }))
                  : Effect.void,
              ),
            ),
          statements: <A, E>(work: Effect.Effect<A, E>) =>
            Effect.gen(function* () {
              const sent: Array<string> = [];
              let beforeAnyAnswer = 0;
              const value = yield* work.pipe(
                Effect.provideService(Statement.CurrentTransformer, (statement) =>
                  Effect.gen(function* () {
                    if (sent.push(statement.compile()[0]) === 1) {
                      yield* turns;
                      beforeAnyAnswer = sent.length;
                    }
                    return statement;
                  }),
                ),
              );
              return { value, sent, beforeAnyAnswer };
            }),
          withUnreadableAccounts: <A, E>(work: Effect.Effect<A, E>) =>
            work.pipe(
              Effect.provideService(Statement.CurrentTransformer, (statement, sql) =>
                Effect.succeed(
                  statement.compile()[0].toLowerCase().includes('from "executor_accounts"')
                    ? sql`select * from accounts_nobody_can_read`
                    : statement,
                ),
              ),
            ),
          readWhileAccessChanges: (input: SkillRead, revokes: boolean) =>
            Effect.gen(function* () {
              const first = yield* Effect.forkChild(Effect.exit(read(input)));
              yield* Deferred.await(loading);
              const reader =
                setup.held === "shared" ? yield* Effect.forkChild(Effect.exit(read(input))) : first;
              if (setup.held === "shared") yield* Deferred.await(joining);
              yield* turns;
              events.length = 0;
              revoked = revokes;
              yield* Deferred.succeed(answer, undefined);
              const outcome = yield* Fiber.join(reader);
              yield* Fiber.join(first);
              return outcome;
            }),
        };
      });
  }).pipe(Effect.provide(services));
});
