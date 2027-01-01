import { AppManagementHost } from "@executor-js/app-management";
import {
  catalogUpdateKeys,
  CatalogUpdatesUnavailable,
  catalogUpdatesTick,
} from "@executor-js/app-management/catalog-updates";
import { GroupDatabase } from "@executor-js/hosted-server/groups";
import { BlobKey } from "@executor-js/sdk/core";
import { Clock, Config, Effect, Option } from "effect";
import { HttpClient, type HttpClientResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import { jobCompleted, jobUnitCounts } from "../contracts/job-outcome.ts";
import { cloudBlobs } from "./blobs.ts";
import { cloudEgress } from "./executor.ts";

export const catalogUpdatesControlKey = BlobKey.make("controls/catalog-updates.json");

const tickBudgetMs = 45_000;

const bodyOf = (response: HttpClientResponse.HttpClientResponse) =>
  response.status === 200
    ? response.text
    : Effect.fail(new Error(`The catalog answered ${response.status}`));

export const cloudCatalogUpdates = Effect.gen(function* () {
  const configured = yield* Config.String("EXECUTOR_CATALOG_URL").pipe(Config.option);
  const blobs = yield* cloudBlobs;
  const { client } = yield* cloudEgress;
  return Effect.gen(function* () {
    if (Option.isNone(configured) || !URL.canParse(configured.value)) return jobCompleted;
    const feedUrl = new URL(configured.value);
    const { executor } = yield* Effect.flatten(AppManagementHost);
    const sql = yield* Effect.flatten(GroupDatabase);
    const now = yield* Clock.currentTimeMillis;
    const read = (path: string) =>
      HttpClient.withScope(client)
        .get(new URL(path, feedUrl).href)
        .pipe(Effect.flatMap(bodyOf), Effect.scoped, Effect.timeout("10 seconds"));
    const tick = yield* catalogUpdatesTick(
      { executor, blobs, feed: feedUrl },
      {
        feedUrl,
        keys: catalogUpdateKeys,
        deadline: now + tickBudgetMs,
        control: blobs
          .get(catalogUpdatesControlKey)
          .pipe(Effect.map(Option.map((bytes) => new TextDecoder().decode(bytes)))),
        feed: {
          list: read(`updates.json?at=${now}`),
          updates: (id) => read(`updates/${id}.json?at=${now}`),
          source: (id) => read(`apps/${id}.json?at=${now}`),
        },
      },
    ).pipe(Effect.provideService(SqlClient.SqlClient, sql));
    if (tick.status === "refused" || tick.status === "halted")
      return jobUnitCounts(1, 1, "CatalogUpdatesStopped");
    return jobUnitCounts(tick.handled, tick.failed, "CatalogUpdateFailed");
  }).pipe(
    Effect.tapError((error) => Effect.logError("Catalog updates stopped", error)),
    Effect.mapError(() => new CatalogUpdatesUnavailable()),
    Effect.withSpan("job.catalog-updates"),
  );
}).pipe(Effect.orDie);
