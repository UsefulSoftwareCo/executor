import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { KeyValueStore } from "effect/persistence";
import * as CatalogStore from "../../src/internal/catalog-store.ts";

it.effect(
  "the decoded pieces kept in memory are bounded per store, whatever the number of catalogs",
  () =>
    Effect.gen(function* () {
      const memory = yield* KeyValueStore.KeyValueStore;
      const reads = { count: 0 };
      const counted: KeyValueStore.KeyValueStore = {
        ...memory,
        getUint8Array: (key) =>
          Effect.suspend(() => {
            reads.count++;
            return memory.getUint8Array(key);
          }),
      };
      const stores = yield* Effect.forEach(
        Array.from({ length: 40 }, (_, index) => index),
        (index) =>
          CatalogStore.make(`member-${index}`).pipe(
            Effect.provideService(KeyValueStore.KeyValueStore, counted),
          ),
      );
      for (const [index, store] of stores.entries())
        yield* store.publish("r1", { items: [{ member: index }] });
      for (const store of stores) yield* store.piece("r1", "items", 0);
      const afterFirstReads = reads.count;
      expect(yield* stores[0]!.piece("r1", "items", 0)).toEqual({ member: 0 });
      expect(
        reads.count,
        "the first catalog's piece was let go once forty catalogs had been read",
      ).toBe(afterFirstReads + 1);
      const last = stores[stores.length - 1]!;
      yield* last.piece("r1", "items", 0);
      expect(reads.count, "a piece read just now is still kept").toBe(afterFirstReads + 1);
    }).pipe(Effect.provide(KeyValueStore.layerMemory)),
);
