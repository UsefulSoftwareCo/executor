import { expect, it } from "@effect/vitest";
import { Duration, Effect, Layer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { KeyValueStore } from "effect/persistence";
import * as CatalogStore from "../../src/internal/catalog-store.ts";
import * as Stored from "../../src/internal/openapi/stored.ts";

const origin = "https://api.retry.example.test";
const documentUrl = `${origin}/openapi.json`;
const namespace = "apps/openapi/retry";
const json = { "application/json": { schema: { type: "object" } } };

const version = (label: string) => ({
  openapi: "3.1.0",
  info: { title: "Retry", version: label },
  servers: [{ url: origin }],
  paths: {
    "/items": {
      get: {
        operationId: "items",
        description: `Items, version ${label}`,
        responses: { "200": { description: "Items", content: json } },
      },
    },
  },
});

const part = (freshFor: Duration.Duration) =>
  Stored.make({
    namespace,
    source: { url: documentUrl },
    allowedOrigin: origin,
    patches: [],
    freshFor,
    staleFor: Duration.days(1),
    listedName: (operation) => `retry.${operation.operationId ?? operation.name}`,
    nameFor: (operationId, generated) => `retry.${operationId ?? generated}`,
    sourceNames: () => [],
    readOnly: (method) => method === "GET",
  });

const holding = (inner: KeyValueStore.KeyValueStore, held: string) => {
  let handed = false;
  return KeyValueStore.make({
    ...inner,
    get: (key) =>
      Effect.suspend(() => {
        if (key === `${namespace}/pointer` && !handed) {
          handed = true;
          return Effect.succeed(held);
        }
        return inner.get(key);
      }),
  });
};

it.effect(
  "a reader that took a pointer just before later publishes removed its pieces reads the current catalog, not an empty page or a missing operation",
  () =>
    Effect.gen(function* () {
      const inner = yield* KeyValueStore.KeyValueStore;
      const served = ["A", "B", "C"];
      let downloads = 0;
      const http = HttpClient.make((request) =>
        Effect.sync(() =>
          HttpClientResponse.fromWeb(
            request,
            Response.json(version(served[Math.min(downloads++, served.length - 1)] ?? "C")),
          ),
        ),
      );
      const writer = yield* part(Duration.zero).pipe(
        Effect.provideService(KeyValueStore.KeyValueStore, KeyValueStore.make({ ...inner })),
      );
      const listing = writer.listed.pipe(Effect.provideService(HttpClient.HttpClient, http));
      expect((yield* listing).map((tool) => tool.description)).toEqual(["Items, version A"]);
      const pointerA = yield* inner.get(`${namespace}/pointer`);
      if (pointerA === undefined) return yield* Effect.die(new Error("nothing was published"));
      expect(
        (yield* listing).map((tool) => tool.description),
        "a listing past freshFor answers the stored copy, and reloads it in the background",
      ).toEqual(["Items, version A"]);
      yield* CatalogStore.backgroundSettled;
      expect((yield* listing).map((tool) => tool.description)).toEqual(["Items, version B"]);
      yield* CatalogStore.backgroundSettled;
      expect(downloads, "version C is published, which removes version A's pieces").toBe(3);

      const lister = yield* part(Duration.hours(1)).pipe(
        Effect.provideService(KeyValueStore.KeyValueStore, holding(inner, pointerA)),
      );
      const listed = yield* lister.listed.pipe(Effect.provideService(HttpClient.HttpClient, http));
      expect(
        listed.map((tool) => tool.description),
        "the listing is the current one",
      ).toEqual(["Items, version C"]);

      const caller = yield* part(Duration.hours(1)).pipe(
        Effect.provideService(KeyValueStore.KeyValueStore, holding(inner, pointerA)),
      );
      const resolved = yield* caller
        .operation("retry.items")
        .pipe(Effect.provideService(HttpClient.HttpClient, http));
      expect(
        resolved !== undefined && "operation" in resolved
          ? resolved.operation.description
          : resolved,
        "the call finds the current operation",
      ).toBe("Items, version C");
      expect(downloads, "neither reader downloaded the document again").toBe(3);
    }).pipe(Effect.provide(Layer.fresh(KeyValueStore.layerMemory))),
);
