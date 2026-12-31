import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  churnLargeListings,
  joinedReads,
  readsAfterAFailure,
  readLargeListing,
  recallOlderLargeListing,
} from "../testing/large-listing.ts";
import declarations from "./large-listing-sharing.verifies.ts";

const between = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));

tests(declarations, {
  "pages-share-one-copy": property(
    { tools: between(1, 40), page: between(1, 15), readers: between(1, 4) },
    (input) =>
      Effect.gen(function* () {
        expect(yield* readLargeListing(input)).toEqual({
          whileHeld: 1,
          oneCopy: true,
          retained: { entries: 0, bytes: 0 },
          other: Array.from({ length: input.tools }, (_, index) => `second ${index}`),
          otherLoads: 1,
          afterWindow: { loads: 2, sameCopy: true },
          afterNewer: { loads: 3, replaced: true, kept: true },
          afterChange: 4,
          freed: true,
        });
      }),
    { runs: 12, regressions: { "three pages": { tools: 40, page: 15, readers: 3 } } },
  ),
  "a-read-apart-shares-no-failure": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* joinedReads({ apart: true })).toEqual({
          first: "CredentialsError",
          second: 3,
          evaluated: ["first", "second"],
        });
        expect(yield* joinedReads({ apart: false })).toEqual({
          first: "CredentialsError",
          second: "CredentialsError",
          evaluated: ["first"],
        });
      }),
    { runs: 1 },
  ),
  "a-read-apart-leaves-no-failure": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* readsAfterAFailure({ apart: true })).toEqual({
          first: "AppEvaluationFailed",
          second: 3,
          evaluated: ["first", "second"],
        });
        expect(yield* readsAfterAFailure({ apart: false })).toEqual({
          first: "AppEvaluationFailed",
          second: "AppEvaluationFailed",
          evaluated: ["first"],
        });
      }),
    { runs: 1 },
  ),
  "remembers-few-listings": property({ listings: between(33, 200) }, ({ listings }) =>
    Effect.gen(function* () {
      expect(yield* churnLargeListings(listings)).toBe(32);
    }),
  ),
  "older-large-listing-keeps-newer": property(
    { older: between(1, 1_000), after: between(1, 1_000) },
    ({ older, after }) =>
      Effect.gen(function* () {
        expect(yield* recallOlderLargeListing(older, older + after)).toBe(older + after);
      }),
  ),
});
