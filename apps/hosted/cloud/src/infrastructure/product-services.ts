import {
  automationUsage,
  HostedBackground,
  HostedExecutor,
  makeSqlUsageStore,
  UsageStore,
  withDeploySetupWake,
  withExecutorAnalytics,
} from "@executor-js/hosted-server";
import { GroupDatabase, GroupsUnavailable } from "@executor-js/hosted-server/groups";
import { HostedAppRuntime } from "@executor-js/hosted-server/app-ui";
import { BlobStore, CachePrefetcher, type MarkdownReader } from "@executor-js/sdk/core";
import { AutomationToolObservation } from "@executor-js/sdk/scheduling";
import { makeExecutionMemo } from "alchemy/Runtime/ExecutionMemo";
import { RuntimeContext } from "alchemy";
import type * as Cloudflare from "alchemy/Cloudflare";
import { Context, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { cloudBuildAsset } from "../implementation/build-storage.ts";
import { cachedBuildAssets } from "../implementation/asset-cache.ts";
import { cloudBlobs } from "./blobs.ts";
import { cloudExecutor, type CloudRegistryFactory } from "./executor.ts";
import { cloudCachePrefetcher } from "./runtime.ts";
import type { AppSources } from "./source.ts";
import { cloudOrigin } from "./stage.ts";
import type { AppDataSupervisor } from "./app-data.ts";

export const mcpAppsHost = false;

export const cloudProductServices = Effect.fn(function* (
  databases: Cloudflare.DurableObject<AppDataSupervisor>,
  sources: AppSources,
  markdown: MarkdownReader,
  registry?: CloudRegistryFactory,
) {
  const origin = yield* cloudOrigin.pipe(Effect.orDie);
  const blobs = yield* cloudBlobs;
  const { executor, database, background } = yield* cloudExecutor(
    databases,
    sources,
    markdown,
    registry,
  );
  const prefetcher = yield* cloudCachePrefetcher(databases);
  const assets = yield* makeExecutionMemo(
    cachedBuildAssets(
      origin,
      (build, path) => cloudBuildAsset(build, path).pipe(Effect.provideService(BlobStore, blobs)),
      (key, range) => blobs.stream(key, range),
    ),
  );
  const sql = database.pipe(
    Effect.map((services) => Context.get(services, SqlClient.SqlClient)),
    Effect.provide(RuntimeContext.phantom),
  );
  const usage = makeSqlUsageStore(sql);
  const automation = automationUsage(usage);
  const sdk = executor.pipe(
    Effect.provideService(AutomationToolObservation, automation),
    Effect.provide(RuntimeContext.phantom),
  );
  const withDatabase = <A, E>(work: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    database.pipe(
      Effect.flatMap((services) => work.pipe(Effect.provideContext(services))),
      Effect.provide(RuntimeContext.phantom),
    );
  const services = Layer.mergeAll(
    Layer.succeed(
      HostedExecutor,
      sdk.pipe(Effect.map((executor) => withDeploySetupWake(withExecutorAnalytics(executor)))),
    ),
    Layer.succeed(HostedBackground, (work) =>
      background(work).pipe(Effect.provide(RuntimeContext.phantom)),
    ),
    Layer.succeed(GroupDatabase, sql.pipe(Effect.mapError(() => new GroupsUnavailable()))),
    Layer.succeed(CachePrefetcher, prefetcher),
    Layer.succeed(UsageStore, usage),
    Layer.succeed(AutomationToolObservation, automation),
    Layer.succeed(HostedAppRuntime, {
      asset: ({ build, path }) =>
        assets.pipe(
          Effect.flatMap((read) => read(build, path)),
          Effect.provide(RuntimeContext.phantom),
        ),
    }),
  );
  return { origin, blobs, sdk, sql, withDatabase, services, usage };
});
