import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { Clock, Effect, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import {
  AccountId,
  BuildId,
  CurrentActor,
  OwnerId,
  SourceError,
  WebhookId,
  WorkflowRunId,
  createExecutor,
  makeExecutorStorage,
  runtimeAdapter,
  type App,
  type AppRequirements,
  type SourceFiles,
} from "@executor-js/sdk/core";
import { markdownRefusals } from "@executor-js/sdk/markdown";
import { memoryRepositories } from "@executor-js/sdk/testing";
import { pgliteLayer } from "../../fumadb-effect/src/implementation/pglite.ts";
import { database } from "../../sdk/src/implementation/database.ts";
import { memoryBlobStore } from "../../sdk/src/implementation/memory-blobs.ts";
import {
  automaticUpdatesState,
  catalogSourceDigest,
  followCatalogRelease,
} from "../src/implementation/catalog-follow.ts";

export const owner = OwnerId.make("organization:acme");
export const feed = new URL("https://catalog.example/");
export const deskPackage = "@executor.sh/desk";

export interface DeskSource {
  readonly answer: string;
  readonly label?: string;
  readonly hosts?: ReadonlyArray<string>;
  readonly fields?: ReadonlyArray<string>;
  readonly cardinality?: "one" | "many";
  readonly scope?: "app" | "user";
  readonly slot?: string;
  readonly sql?: boolean;
}

export const deskFiles = (source: DeskSource): SourceFiles => [
  { path: "package.json", content: JSON.stringify({ name: deskPackage, type: "module" }) },
  { path: "index.ts", content: `export default ${JSON.stringify(source)};\n` },
];

const declared = (source: DeskSource) => {
  const requirement = {
    definition: {
      name: "Desk",
      auth: {
        token: {
          type: "secrets",
          label: source.label ?? "Token",
          fields: {
            type: "object",
            properties: Object.fromEntries(
              (source.fields ?? ["token"]).map((field) => [field, { type: "string" }]),
            ),
          },
        },
      },
      hosts: source.hosts ?? ["desk.example"],
    },
    cardinality: source.cardinality ?? "many",
  };
  const slot = { [source.slot ?? "desk"]: requirement };
  return {
    accounts: source.scope === "app" ? { app: slot, user: {} } : { app: {}, user: slot },
    ...(source.sql === true ? { sql: true } : {}),
  };
};

const advancing = Effect.map(Clock.Clock, (clock): Clock.Clock => {
  let read = 0;
  const now = () => clock.currentTimeMillisUnsafe() + ++read;
  return {
    currentTimeMillisUnsafe: now,
    currentTimeMillis: Effect.sync(now),
    currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
    currentTimeNanos: clock.currentTimeNanos,
    monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: clock.monotonicTimeNanos,
    sleep: (duration) => clock.sleep(duration),
  };
});

const makeHost = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const storage = yield* makeExecutorStorage({ provider: "postgresql" });
  yield* storage.migrate;
  const blobs = memoryBlobStore();
  const builds = new Map<string, DeskSource>();
  const once = () => {
    let work: Effect.Effect<unknown, unknown> = Effect.void;
    return {
      set: (next: Effect.Effect<unknown, unknown>) => Effect.sync(() => void (work = next)),
      run: Effect.suspend(() => {
        const next = work;
        work = Effect.void;
        return next.pipe(Effect.orDie);
      }),
    };
  };
  const duringBuild = once();
  const beforeUpdateIsSaved = once();
  const beforeGoingLive = once();
  let sourceReadable = true;
  const repositories = memoryRepositories();
  const whileReadable = <A, E>(read: Effect.Effect<A, E>) =>
    Effect.suspend((): Effect.Effect<A, E | SourceError> =>
      sourceReadable ? read : Effect.fail(new SourceError({ reason: "git" })),
    );
  const runtime = {
    build: ({ files }: { readonly files: SourceFiles }) =>
      Effect.gen(function* () {
        yield* duringBuild.run;
        const file = files.find(({ path }) => path === "index.ts");
        const text = file !== undefined && "content" in file ? file.content : "";
        const source = JSON.parse(text.slice("export default ".length, -2)) as DeskSource;
        const build = BuildId.make(`bld_${crypto.randomUUID()}`);
        builds.set(build, source);
        return { build, requirements: declared(source) };
      }),
    migrate: () => Effect.succeed({ applied: [] }),
    inspect: () =>
      Effect.succeed({
        tools: [
          {
            name: "which",
            kind: "query",
            description: "Says which version answers",
            inputSchema: { type: "object" },
          },
        ],
        routers: [],
      }),
    call: ({ build }: { readonly build: string }) =>
      Effect.sync(() => builds.get(build)?.answer ?? "unknown build"),
  };
  const executor = yield* createExecutor({
    database: storage,
    credentials: {
      encrypt: () => Effect.die("unused"),
      decrypt: () => Effect.succeed(Redacted.make({ token: "desk-token" })),
    },
    git: {
      ...repositories,
      history: (id: Parameters<typeof repositories.history>[0]) =>
        whileReadable(repositories.history(id)),
      read: (...input: Parameters<typeof repositories.read>) =>
        whileReadable(repositories.read(...input)),
    },
    markdown: markdownRefusals,
    blobs,
    runtime: runtimeAdapter(runtime as never),
  } as never);
  const db = database(storage);
  const digest = (files: SourceFiles) =>
    catalogSourceDigest(files).pipe(Effect.map((value) => value ?? "not text"));
  const main = (app: App) =>
    executor.apps.workspace({ owner, app: app.id }).pipe(Effect.map(({ files }) => files));
  return {
    main,
    withSourceUnreadable: <A, E, R>(work: Effect.Effect<A, E, R>) =>
      Effect.acquireUseRelease(
        Effect.sync(() => void (sourceReadable = false)),
        () => work,
        () => Effect.sync(() => void (sourceReadable = true)),
      ),
    duringBuild: duringBuild.set,
    beforeUpdateIsSaved: beforeUpdateIsSaved.set,
    beforeGoingLive: beforeGoingLive.set,
    start: (app: App, work: "schedule" | "webhook" | "workflow") =>
      Effect.gen(function* () {
        const version = app.activeVersion;
        if (version === null) return yield* Effect.die("The install deployed nothing");
        const shared = { app: app.id, owner, name: work, actor: "user_desk" };
        const started = {
          ...shared,
          key: work,
          deployment: version,
          accounts: {},
          failure: null,
          encrypted: new Uint8Array([1]),
          createdAt: new Date(0),
        };
        if (work === "schedule")
          yield* db.create("schedules", {
            ...shared,
            id: `sch_${crypto.randomUUID()}`,
            timing: { every: "1 hour" },
            enabled: true,
            approvalMode: "ask",
            nextAt: null,
            activeRun: null,
            revision: "1",
          });
        if (work === "webhook")
          yield* db.create("webhooks", {
            ...started,
            id: WebhookId.make(`whk_${crypto.randomUUID()}`),
            sourceAccount: AccountId.make("acc_desk"),
            callbackUrl: "https://executor.example/hook",
            status: "active",
            revision: "1",
            leaseUntil: new Date(0),
          });
        if (work === "workflow")
          yield* db.create("workflowRuns", {
            ...started,
            id: WorkflowRunId.make(`run_${crypto.randomUUID()}`),
            status: "completed",
          });
      }),
    deploy: (app: App, source: DeskSource) =>
      executor.apps.deploy({ owner, app: app.id, files: deskFiles(source) }),
    write: (source: DeskSource, name: string) =>
      executor.apps
        .deploy({ owner, name, files: deskFiles(source) })
        .pipe(Effect.flatMap(({ app }) => main(app).pipe(Effect.as(app)))),
    allowUpdates: (app: App, allowed: boolean) =>
      executor.apps.allowUpdates({ owner, app: app.id, allowed }),
    updates: (
      app: App,
      record:
        | {
            readonly current: DeskSource;
            readonly follows: ReadonlyArray<DeskSource>;
            readonly holds: ReadonlyArray<DeskSource>;
          }
        | undefined,
    ) =>
      automaticUpdatesState({ executor, blobs, feed }, { owner, app: app.id }, () =>
        record === undefined
          ? Effect.succeed(undefined)
          : Effect.all({
              version: Effect.succeed(1 as const),
              package: Effect.succeed(deskPackage),
              digest: digest(deskFiles(record.current)),
              follows: Effect.forEach(record.follows, (source) => digest(deskFiles(source))),
              holds: Effect.forEach(record.holds, (source) => digest(deskFiles(source))),
            }),
      ).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
    activate: (app: App) =>
      app.activeVersion === null
        ? Effect.die("The install deployed nothing")
        : executor.apps.activate({ owner, app: app.id, version: app.activeVersion }),
    save: (app: App, source: DeskSource, message = "Save") =>
      Effect.gen(function* () {
        const { revision } = yield* executor.apps.workspace({ owner, app: app.id });
        yield* executor.apps.commit({
          owner,
          app: app.id,
          expected: revision.commit,
          files: deskFiles(source),
          message,
        });
      }),
    install: (
      source: DeskSource,
      options: {
        readonly name?: string;
        readonly reference?: string;
        readonly package?: string;
        readonly opened?: boolean;
      } = {},
    ) =>
      (
        executor.apps.copy({
          owner,
          name: options.name ?? "Desk",
          from: {
            files: deskFiles(source),
            origin: {
              reference: options.reference ?? new URL("apps/desk.json", feed).href,
              name: options.package ?? deskPackage,
              commit: null,
            },
            activation: "deploy",
          },
        } as never) as Effect.Effect<App, unknown>
      ).pipe(Effect.tap((app) => (options.opened === false ? Effect.void : main(app)))),
    connect: (app: App) =>
      Effect.gen(function* () {
        const [requirement] = Object.values(app.requirements.accounts);
        if (requirement === undefined) return yield* Effect.die("The app declares no account");
        const id = AccountId.make(`acc_${crypto.randomUUID()}`);
        yield* db.create("accounts", {
          id,
          owner,
          provider: requirement.provider,
          method: "token",
          label: "Desk",
          encryptedCredentials: new Uint8Array([1]),
          createdAt: new Date(0),
        });
        return id;
      }),
    call: (app: App, account: AccountId) =>
      (
        executor.tools.call({
          owner,
          app: app.id,
          tool: "which",
          input: {},
          accounts: { app: {}, user: { desk: [account] } },
        } as never) as Effect.Effect<{ readonly value?: unknown }, unknown>
      ).pipe(Effect.map(({ value }) => value)),
    answer: (app: App) =>
      executor.apps.get({ owner, app: app.id }).pipe(
        Effect.flatMap(({ activeVersion }) =>
          activeVersion === null
            ? Effect.die("The app runs nothing")
            : executor.apps.version({ owner, app: app.id, version: activeVersion }),
        ),
        Effect.map(({ build }) => builds.get(build)?.answer),
      ),
    current: (app: App) => executor.apps.get({ owner, app: app.id }),
    versions: (app: App) => executor.apps.versions({ owner, app: app.id }),
    follow: (
      app: App,
      release: DeskSource,
      options: {
        readonly from: ReadonlyArray<DeskSource>;
        readonly mode?: "report" | "apply";
        readonly interrupted?: boolean;
        readonly package?: string;
      },
    ) =>
      Effect.gen(function* () {
        const files = deskFiles(release);
        return yield* followCatalogRelease(
          {
            blobs,
            feed,
            executor: {
              apps: {
                ...executor.apps,
                commit: (input: Parameters<typeof executor.apps.commit>[0]) =>
                  beforeUpdateIsSaved.run.pipe(Effect.andThen(executor.apps.commit(input))),
                deployReplacing: <E>(
                  input: Parameters<typeof executor.apps.deployReplacing>[0],
                  accept?: (requirements: AppRequirements) => Effect.Effect<void, E>,
                ) =>
                  executor.apps.deployReplacing(input, (requirements) =>
                    (accept?.(requirements) ?? Effect.void).pipe(
                      Effect.andThen(beforeGoingLive.run),
                    ),
                  ),
              },
            },
          },
          {
            owner,
            app: app.id,
            mode: options.mode ?? "apply",
            ...(options.interrupted === undefined ? {} : { interrupted: options.interrupted }),
            release: {
              package: options.package ?? deskPackage,
              files,
              digest: yield* digest(files),
              follows: new Set(
                yield* Effect.forEach(options.from, (source) => digest(deskFiles(source))),
              ),
            },
          },
        );
      }).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
  };
});

export type CatalogFollowTestHost = Effect.Success<typeof makeHost>;

export const withCatalogFollowHost = <A, E>(
  use: (host: CatalogFollowTestHost) => Effect.Effect<A, E>,
) =>
  makeHost.pipe(
    Effect.flatMap(use),
    Effect.provideServiceEffect(Clock.Clock, advancing),
    Effect.provideService(CurrentActor, "user_desk" as never),
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(pgliteLayer({}), NodeCrypto.layerSecureRandom, NodeCrypto.layerDigest),
    ),
  );
