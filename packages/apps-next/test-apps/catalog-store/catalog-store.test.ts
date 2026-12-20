import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { KeyValueStore } from "effect/persistence";
import * as CatalogStore from "../../src/internal/catalog-store.ts";

it.effect(
  "a reader holding the last pointer still reads its pieces after a publish, and a stale touch never brings an old pointer back",
  () =>
    Effect.gen(function* () {
      const writer = yield* CatalogStore.make("apps/test/catalog");
      yield* writer.publish("a", { page: [["a0"], ["a1"]] });
      const reader = yield* CatalogStore.make("apps/test/catalog");
      const held = yield* reader.pointer;
      expect(held?.revision).toBe("a");
      yield* writer.publish("b", { page: [["b0"]] });
      expect(
        yield* reader.piece("a", "page", 1),
        "a piece of the revision a reader holds is still there after one publish",
      ).toEqual(["a1"]);
      if (held === undefined) return yield* Effect.die(new Error("no pointer was held"));
      const touched = yield* writer.touch(held);
      expect(touched.revision, "a touch of a replaced pointer answers the current one").toBe("b");
      expect((yield* reader.pointer)?.revision, "and leaves the store pointing at it").toBe("b");
      yield* writer.publish("c", { page: [["c0"]] });
      expect(
        yield* writer.piece("a", "page", 0),
        "a revision two publishes back is removed",
      ).toBeUndefined();
      expect(yield* writer.piece("b", "page", 0)).toEqual(["b0"]);
    }).pipe(Effect.provide(KeyValueStore.layerMemory)),
);
