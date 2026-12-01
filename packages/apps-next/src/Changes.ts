/**
 * Refresh on data change. A write to the app's own tables tells open pages by
 * itself; `notify` is for a change the database cannot see, such as mail
 * archived in Gmail, which the app learned about some other way.
 */
import { Effect } from "effect";
import { Host } from "./internal/host.ts";

/** Tell the app's open pages that its data changed, so they fetch again. Does nothing outside Executor. */
export const notify: Effect.Effect<void> = Effect.gen(function* () {
  const pages = (yield* Host).capabilities?.pages;
  if (pages !== undefined) yield* Effect.promise(() => pages.changed());
});
