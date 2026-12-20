// #region changes
import { Changes } from "apps";
import { Effect } from "effect";

// A write to the app's own tables refreshes open pages by itself. A change the database
// cannot see (mail archived elsewhere, say) is announced:
export const afterArchive = Effect.gen(function* () {
  yield* Effect.log("archived in Gmail");
  yield* Changes.notify;
});
// #endregion changes
