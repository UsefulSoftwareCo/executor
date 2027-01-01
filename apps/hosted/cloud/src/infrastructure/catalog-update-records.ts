import { CatalogUpdateRecord } from "@executor-js/app-management/contracts/catalog-follow";
import { HostedCatalogUpdates } from "@executor-js/hosted-server";
import { StorageError } from "@executor-js/sdk/core";
import { Effect, Layer, Schema } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { cloudBlobs } from "./blobs.ts";

const decodeRecord = Schema.decodeUnknownEffect(Schema.fromJsonString(CatalogUpdateRecord));

export const cloudCatalogUpdateRecords = (
  client: HttpClient.HttpClient | undefined,
  feedUrl: string | undefined,
) =>
  Effect.gen(function* () {
    const blobs = yield* cloudBlobs;
    return Layer.succeed(
      HostedCatalogUpdates,
      client === undefined || feedUrl === undefined || !URL.canParse(feedUrl)
        ? undefined
        : {
            feed: new URL(feedUrl),
            blobs,
            record: (id) =>
              Effect.gen(function* () {
                const response = yield* HttpClient.withScope(client).get(
                  new URL(`updates/${encodeURIComponent(id)}.json`, feedUrl).href,
                );
                if (response.status === 404) return undefined;
                if (response.status !== 200) return yield* new StorageError();
                return yield* decodeRecord(yield* response.text);
              }).pipe(
                Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
                Effect.scoped,
                Effect.timeout("10 seconds"),
                Effect.mapError(() => new StorageError()),
              ),
          },
    );
  });
