import type { DurableObjectState, WorkerLoader } from "@cloudflare/workers-types";
import { Effect, Schema } from "effect";

// external: reading a facet's size needs a class running on its storage. This one has none of the app's code.
const measure = {
  mainModule: "stored.js",
  modules: {
    "stored.js": `import { DurableObject } from "cloudflare:workers";
export class Stored extends DurableObject {
  bytes() { return this.ctx.storage.sql.databaseSize; }
}`,
  },
  compatibilityDate: "2026-07-30",
};
const Stored = Schema.declare(
  (value): value is { readonly bytes: () => Promise<number> } =>
    typeof value === "object" && value !== null && "bytes" in value,
);

export interface StoredData {
  readonly bytes: number | null;
  readonly restorePoint: string | null;
}

export const facetErasure = (
  state: DurableObjectState,
  loader: Pick<WorkerLoader, "get">,
  release: () => boolean,
) => {
  const alone = <A>(work: () => Promise<A>) =>
    Effect.promise(() => state.blockConcurrencyWhile(work));
  const stored: Effect.Effect<StoredData> = alone(async () => {
    if (!release()) return { bytes: null, restorePoint: null };
    const restorePoint = await state.storage.getCurrentBookmark().catch(() => null);
    const facet = Schema.decodeUnknownSync(Stored)(
      state.facets.get("data", () => ({
        class: loader.get("stored-data", async () => measure).getDurableObjectClass("Stored"),
      })),
    );
    const bytes = await facet.bytes();
    release();
    return { bytes, restorePoint };
  });
  const erase: Effect.Effect<boolean> = alone(async () => {
    if (!release()) return false;
    state.facets.delete("data");
    await state.storage.deleteAlarm();
    await state.storage.deleteAll();
    return true;
  });
  const restore = (restorePoint: string): Effect.Effect<boolean> =>
    alone(async () => {
      if (!release()) return false;
      await state.storage.onNextSessionRestoreBookmark(restorePoint);
      // external: the restore happens when the object starts again, and aborting before the reply is sent would lose it.
      state.waitUntil(
        new Promise((resolve) => setTimeout(resolve, 100)).then(() => state.abort("Restoring")),
      );
      return true;
    });
  return { stored, erase, restore };
};
