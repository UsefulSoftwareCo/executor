import { Effect } from "effect";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { TestClock } from "effect/testing";
import { listingServer } from "./listing-room.ts";

export const collect = Effect.promise(async () => {
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as () => void;
  for (let round = 0; round < 5; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    gc();
  }
});

export const keptAfterRead = Effect.gen(function* () {
  const server = yield* listingServer({ savedMs: 0, loadMs: 40_000, writeMs: 0 });
  yield* server.save("app_large_one", 3_600_000);
  let read = 0;
  let given: WeakRef<object> | undefined;
  yield* Effect.forkScoped(
    Effect.map(server.listing("app_large_one", {}), (listing) => {
      read = listing.items.length;
      given = new WeakRef(listing.items);
    }),
  );
  yield* server.pass(100);
  yield* collect;
  return {
    read,
    refreshing: server.seen.loading === 1,
    kept: given?.deref() !== undefined,
  };
}).pipe(Effect.provide(TestClock.layer()));
