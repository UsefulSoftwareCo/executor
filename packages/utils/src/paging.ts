import { Effect, Schema } from "effect";
import { UserFacingError } from "./user-facing-error.ts";

export const PagingStalled = UserFacingError.define({
  tag: "PagingStalled",
  status: 502,
  fields: { listing: Schema.String },
  recorded: ({ listing }) => `Listing ${listing} returned a cursor it had already returned`,
  presentation: ({ listing }) => ({
    title: "A listing stopped making progress",
    description: `Listing ${listing} returned a next page that was already read, so it was stopped instead of repeating forever.`,
    retryable: false,
    recovery: {
      action: "Do not repeat the same request. Narrow it, or report the problem if it continues.",
      instructions:
        "The listing's next cursor repeated, so its pages never end. Do not call it again in a loop. Tell the user the listing is incomplete.",
    },
  }),
});
export type PagingStalled = typeof PagingStalled.Type;

export const pageProgress = (listing: string) => {
  const seen = new Set<string>();
  return (next: string | undefined): Effect.Effect<void, PagingStalled> =>
    Effect.suspend(() => {
      if (next === undefined) return Effect.void;
      if (seen.has(next)) return Effect.fail(new PagingStalled({ listing }));
      seen.add(next);
      return Effect.void;
    });
};
