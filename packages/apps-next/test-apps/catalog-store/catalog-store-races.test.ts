import { expect, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Ref } from "effect";
import { KeyValueStore } from "effect/persistence";
import * as CatalogStore from "../../src/internal/catalog-store.ts";

const held = Effect.gen(function* () {
  const inner = yield* KeyValueStore.KeyValueStore;
  const gate = yield* Ref.make<Deferred.Deferred<void> | undefined>(undefined);
  const reached = yield* Deferred.make<void>();
  const store: KeyValueStore.KeyValueStore = {
    ...inner,
    set: (key, value) =>
      Effect.gen(function* () {
        const holding = key.endsWith("/pointer")
          ? yield* Ref.getAndSet(gate, undefined)
          : undefined;
        if (holding !== undefined) {
          yield* Deferred.succeed(reached, undefined);
          yield* Deferred.await(holding);
        }
        return yield* inner.set(key, value);
      }),
  };
  const holdNextPointerWrite = Effect.gen(function* () {
    const release = yield* Deferred.make<void>();
    yield* Ref.set(gate, release);
    return release;
  });
  return { store, holdNextPointerWrite, reached };
});

const pointerOf = (store: KeyValueStore.KeyValueStore) =>
  Effect.flatMap(CatalogStore.make("apps/test/races"), (catalog) => catalog.pointer).pipe(
    Effect.provideService(KeyValueStore.KeyValueStore, store),
  );

it.live(
  "a touch held between reading and writing the pointer never brings back a pointer a publish replaced",
  () =>
    Effect.gen(function* () {
      const { store, holdNextPointerWrite, reached } = yield* held;
      const catalog = yield* CatalogStore.make("apps/test/races").pipe(
        Effect.provideService(KeyValueStore.KeyValueStore, store),
      );
      const a = yield* catalog.publish("a", { page: [["a0"]] });
      const release = yield* holdNextPointerWrite;
      const touching = yield* Effect.forkChild(catalog.touch(a));
      yield* Deferred.await(reached);
      const publishing = yield* Effect.forkChild(catalog.publish("b", { page: [["b0"]] }));
      yield* Effect.sleep("200 millis");
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(touching);
      yield* Fiber.join(publishing);
      expect((yield* pointerOf(store))?.revision, "the pointer still names the later publish").toBe(
        "b",
      );
    }).pipe(Effect.provide(KeyValueStore.layerMemory)),
);

it.live("two publishes that overlap each keep the revision they really replaced", () =>
  Effect.gen(function* () {
    const { store, holdNextPointerWrite, reached } = yield* held;
    const catalog = yield* CatalogStore.make("apps/test/races").pipe(
      Effect.provideService(KeyValueStore.KeyValueStore, store),
    );
    yield* catalog.publish("a", { page: [["a0"]] });
    const release = yield* holdNextPointerWrite;
    const first = yield* Effect.forkChild(catalog.publish("b", { page: [["b0"]] }));
    yield* Deferred.await(reached);
    const second = yield* Effect.forkChild(catalog.publish("c", { page: [["c0"]] }));
    yield* Effect.sleep("200 millis");
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(first);
    yield* Fiber.join(second);
    const pointer = yield* pointerOf(store);
    const other = pointer?.revision === "c" ? "b" : "c";
    expect(pointer?.previous, "the pointer keeps the publish it really replaced").toBe(other);
    expect(
      yield* catalog.piece("a", "page", 0),
      "and the one before that is removed rather than left behind",
    ).toBeUndefined();
  }).pipe(Effect.provide(KeyValueStore.layerMemory)),
);
