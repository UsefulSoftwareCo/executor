import {
  Cause,
  Clock,
  ConfigProvider,
  Context,
  Duration,
  Effect,
  Inspectable,
  Layer,
  Logger,
  type Scope,
} from "effect";
import { ClusterWorkflowEngine, SingleRunner } from "effect/cluster";
import * as Digest from "effect/crypto/Digest";
import { HttpClient, HttpEffect, HttpRouter } from "effect/http";
import { KeyValueStore } from "effect/persistence";
import { Migrator, SqlClient } from "effect/sql";
import { DurableClock } from "effect/workflow";
import { type CallerIdentity, IDENTITY_HEADER } from "../contract.ts";
import * as Files from "../internal/files.ts";
import { Host } from "../internal/host.ts";
import { answeredWithResponse } from "../internal/route-answer.ts";
import { standInCapabilities } from "../internal/stand-in-host.ts";
import { sqlMigrationByStatement } from "../migrations.ts";
import * as Settings from "../Settings.ts";
import { offline, type PreviewConfig } from "./config.ts";
import * as SqliteWasm from "./SqliteWasm.ts";

/** One migration: its SQL text, or a migration Effect. */
export type Migration = string | Effect.Effect<void, unknown, SqlClient.SqlClient>;

export const PREVIEW_ORIGIN = "http://app.preview";

export interface RuntimeOptions {
  readonly config: PreviewConfig<unknown, unknown>;
  /** The app's migrations, keyed as `Migrator.fromRecord` reads them (`0001_init`). */
  readonly migrations: Readonly<Record<string, Migration>>;
  readonly sqlite3: SqliteWasm.Sqlite3Static;
  /** Called, at most every 25ms, after the app's data changed. */
  readonly onChanged?: (() => void) | undefined;
  readonly appUrl?: string | undefined;
}

export interface PreviewApp {
  /** One request to the app, as the preview's signed-in person. */
  readonly fetch: (request: Request) => Promise<Response>;
  readonly sql: SqlClient.SqlClient;
  readonly session: CallerIdentity;
}

const internalTable = /\b(?:cluster_|apps_)\w*/u;

const appFrom = (app: unknown): Layer.Layer<never, unknown, unknown> =>
  Layer.isLayer(app)
    ? (app as Layer.Layer<never, unknown, unknown>)
    : Layer.effectDiscard(
        Effect.die(new Error("The app's index.ts must export its Layer as `app`.")),
      );

const startingAt = (now: number | Date, real: Clock.Clock): Clock.Clock => {
  const offset = (now instanceof Date ? now.getTime() : now) - real.currentTimeMillisUnsafe();
  const millis = () => real.currentTimeMillisUnsafe() + offset;
  const nanos = () => real.currentTimeNanosUnsafe() + BigInt(offset) * 1_000_000n;
  return {
    currentTimeMillisUnsafe: millis,
    currentTimeMillis: Effect.sync(millis),
    currentTimeNanosUnsafe: nanos,
    currentTimeNanos: Effect.sync(nanos),
    monotonicTimeNanosUnsafe: () => real.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: real.monotonicTimeNanos,
    sleep: (duration) => real.sleep(duration),
  };
};

const printed = Logger.make((log) => {
  if (log.logLevel !== "Error" && log.logLevel !== "Fatal") return;
  const message = (Array.isArray(log.message) ? log.message : [log.message])
    .map((part) => (typeof part === "string" ? part : Inspectable.toStringUnknown(part)))
    .join(" ");
  console.error(
    `[app] ${message}${log.cause.reasons.length === 0 ? "" : `\n${Cause.pretty(log.cause)}`}`,
  );
});

/**
 * Build the app in this process, over a fresh in-memory database: migrations, then `seed`, then
 * the app's Layer. It closes with the surrounding scope.
 */
export const make = (
  app: unknown,
  options: RuntimeOptions,
): Effect.Effect<PreviewApp, unknown, Scope.Scope> =>
  Effect.gen(function* () {
    const { config } = options;
    const scope = yield* Effect.scope;
    const appUrl = options.appUrl ?? PREVIEW_ORIGIN;
    let pending: ReturnType<typeof setTimeout> | undefined;
    const changed = () => {
      if (options.onChanged === undefined || pending !== undefined) return;
      pending = setTimeout(() => {
        pending = undefined;
        options.onChanged?.();
      }, 25);
    };
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (pending !== undefined) clearTimeout(pending);
      }),
    );
    const clock =
      config.now === undefined ? yield* Clock.Clock : startingAt(config.now, yield* Clock.Clock);
    const everyFiberClock = Layer.succeed(Clock.Clock, clock);
    const sqlContext = yield* Layer.buildWithScope(
      SqliteWasm.layer({
        sqlite3: options.sqlite3,
        onWrite: (sql) => {
          if (!internalTable.test(sql)) changed();
        },
      }),
      scope,
    );
    const sqlLayer = Layer.succeedContext(sqlContext);
    const migrations: Record<string, Effect.Effect<void, unknown, SqlClient.SqlClient>> = {};
    for (const [key, migration] of Object.entries(options.migrations))
      migrations[key] =
        typeof migration === "string" ? sqlMigrationByStatement(migration) : migration;
    yield* Migrator.make({})({
      loader: Migrator.fromRecord(migrations),
      table: "apps_migrations",
    }).pipe(Effect.provide(sqlLayer));

    const host = standInCapabilities(
      {
        settings: config.settings,
        settingsVersion: "preview",
        accountsUrl: (name) => `${appUrl}/_executor/accounts/${name}`,
        pagesChanged: changed,
      },
      new Map(Object.entries(config.tokens ?? {})),
      new Set(),
    );
    const cluster = SingleRunner.layer({
      shardingConfig: { shardsPerGroup: 1, entityMessagePollInterval: Duration.minutes(10) },
    }).pipe(
      Layer.provide([sqlLayer, Digest.layerWebCrypto, everyFiberClock]),
      Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord({}))),
    );
    const http = typeof config.http === "function" ? config.http() : (config.http ?? offline);
    const platform = Layer.mergeAll(
      ClusterWorkflowEngine.layer.pipe(Layer.provideMerge(cluster)),
      sqlLayer,
      HttpRouter.layer,
      Layer.succeed(HttpClient.HttpClient, http),
      KeyValueStore.layerSql({ table: "apps_key_value" }).pipe(Layer.provide(sqlLayer)),
      Files.layer(host.files),
      Layer.succeed(Host, { capabilities: host, appId: "preview", appUrl }),
      ConfigProvider.layer(Settings.configProvider({ ...config.settings }, null)),
      Layer.succeed(DurableClock.InMemoryThreshold, Duration.zero),
      Logger.layer([printed]),
      everyFiberClock,
    );
    const services = (yield* Layer.buildWithScope(
      config.layer === undefined
        ? platform
        : (Layer.provideMerge(config.layer, platform) as typeof platform),
      scope,
    )) as Context.Context<unknown>;
    const built = (yield* Layer.buildWithScope(
      appFrom(app).pipe(Layer.provide(Layer.succeedContext(services))) as Layer.Layer<
        unknown,
        unknown,
        never
      >,
      scope,
    )) as Context.Context<unknown>;
    const context = Context.merge(services, built) as Context.Context<
      HttpRouter.HttpRouter | SqlClient.SqlClient
    >;
    if (config.seed !== undefined)
      yield* (config.seed as Effect.Effect<void, unknown, unknown>).pipe(
        Effect.provide(context),
      ) as Effect.Effect<void, unknown>;
    const handler = HttpEffect.toWebHandlerWith(context)(
      answeredWithResponse(Context.get(context, HttpRouter.HttpRouter).asHttpEffect()) as never,
    ) as (request: Request) => Promise<Response>;
    const session: CallerIdentity = {
      user: { id: config.session.id, name: config.session.name, email: config.session.email },
      organization: { id: "preview" },
      ...(config.session.role === undefined ? {} : { role: config.session.role }),
    };
    const identity = JSON.stringify(session);
    return {
      sql: Context.get(context, SqlClient.SqlClient),
      session,
      fetch: (request) => {
        const headers = new Headers(request.headers);
        headers.set(IDENTITY_HEADER, identity);
        return handler(new Request(request, { headers }));
      },
    } satisfies PreviewApp;
  });
