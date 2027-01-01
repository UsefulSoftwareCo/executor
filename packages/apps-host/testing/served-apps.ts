import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  StorageError,
  createExecutor,
  makeExecutorStorage,
  runtimeAdapter,
  type Executor,
} from "@executor-js/sdk/core";
import { markdownRefusals } from "@executor-js/sdk/markdown";
import { memoryRepositories } from "@executor-js/sdk/testing";
import { Effect, Layer, Redacted, Tracer } from "effect";
import { SqlClient } from "effect/sql";
import { pgliteLayer } from "../../fumadb-effect/src/implementation/pglite.ts";
import { memoryBlobStore } from "../../sdk/src/implementation/memory-blobs.ts";
import type { ControlPlane } from "../src/node/control-plane.ts";
import { AppsHostPlane, withAppsHost, type AppsHostOptions } from "../src/node/executor.ts";
import { migrateAppsHost } from "../src/node/storage-migrations.ts";

export const formats = ["today", "new", "both", "undeployed"] as const;
export type Format = (typeof formats)[number];

export const servedAppsHost = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const storage = yield* makeExecutorStorage({ provider: "postgresql" });
  yield* storage.migrate;
  const base: Executor = yield* createExecutor({
    database: storage,
    secret: Redacted.make("0".repeat(64)),
    git: memoryRepositories(),
    markdown: markdownRefusals,
    blobs: memoryBlobStore(),
    runtime: runtimeAdapter({} as never),
  } as never);
  const wrapped = yield* withAppsHost({
    migrate: migrateAppsHost,
    sql,
    toolSearch: storage.toolSearch,
    markdown: markdownRefusals,
    start: () => Effect.die(new Error("Listing apps started the app host")),
    appUrl: () => Effect.succeed("http://localhost"),
  } as unknown as AppsHostOptions)(base);

  const asked: Array<ReadonlyArray<string>> = [];
  const refusing = { reads: 0 };
  const plane: ControlPlane = wrapped[AppsHostPlane];
  const ask = <Apps, A>(
    apps: Apps,
    read: (apps: Apps) => Effect.Effect<A, StorageError>,
  ): Effect.Effect<A, StorageError> =>
    Effect.suspend(() => {
      asked.push(Array.isArray(apps) ? apps.map(String) : [String(apps)]);
      if (refusing.reads === 0) return Effect.andThen(Effect.yieldNow, read(apps));
      refusing.reads -= 1;
      return Effect.fail(new StorageError());
    });
  const executor = {
    ...wrapped,
    [AppsHostPlane]: {
      ...plane,
      active: (app) => ask(app, plane.active),
      activeAll: ask("every app", () => plane.activeAll),
      activeFor: (apps) => ask(apps, plane.activeFor),
      activeIdsFor: (apps) => ask(apps, plane.activeIdsFor),
      activeIdsOwnedBy: (owner) => ask(owner, plane.activeIdsOwnedBy),
      pageTools: (apps) => ask(apps, plane.pageTools),
    } satisfies ControlPlane,
  };

  const save = (app: { readonly id: string; readonly owner: string; readonly format: Format }) =>
    Effect.gen(function* () {
      const { id, owner, format } = app;
      const slug = id.replaceAll("_", "-");
      yield* sql`insert into executor_apps (id, code, owner, name, created_at, slug)
        values (${id}, ${`code_${id}`}, ${owner}, ${id}, now(), ${slug})`;
      if (format === "today" || format === "both") {
        yield* sql`insert into executor_deployments
          (id, code, owner, build, requirements, created_at, file_count)
          values (${`dpl_${id}`}, ${`code_${id}`}, ${owner}, 'bld_any', '{"accounts": {}}'::json,
            now(), 1)`;
        yield* sql`update executor_apps set active_deployment = ${`dpl_${id}`} where id = ${id}`;
      }
      if (format === "new" || format === "both") {
        yield* sql`insert into apps_host_deployments
          (id, app, owner, build, description, tools, skills)
          values (${`dpl_new_${id}`}, ${id}, ${owner}, 'bld_any', '{"accounts": []}'::jsonb,
            '[]'::jsonb, '[]'::jsonb)`;
        yield* sql`insert into apps_host_active (app, deployment) values (${id}, ${`dpl_new_${id}`})`;
      }
    });

  return {
    sql,
    executor,
    save,
    whileTheHostCannotRead: <A, E, R>(work: Effect.Effect<A, E, R>) =>
      Effect.acquireUseRelease(
        sql`alter table apps_host_active rename to apps_host_active_away`,
        () => work,
        () => Effect.orDie(sql`alter table apps_host_active_away rename to apps_host_active`),
      ),
    refuseReads: (reads: number) => {
      refusing.reads = reads;
    },
    askedDuring: <A, E, R>(work: Effect.Effect<A, E, R>) =>
      Effect.suspend(() => {
        asked.length = 0;
        const statements: Array<Tracer.Span> = [];
        const tracer = Tracer.make({
          span: (options) => {
            const span = new Tracer.NativeSpan(options);
            if (options.kind === "client") statements.push(span);
            return span;
          },
        });
        return Effect.map(Effect.withTracer(work, tracer), (value) => ({
          value,
          asked: [...asked],
          statements: statements.map((span) => String(span.attributes.get("db.query.text"))),
        }));
      }),
  };
});

export const servedAppsDatabase = Layer.mergeAll(
  pgliteLayer({}),
  NodeCrypto.layerSecureRandom,
  NodeCrypto.layerDigest,
);
