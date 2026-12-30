import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { readBeside } from "../testing/saved-copy.ts";
import declarations from "./saved-copy.verifies.ts";

const Small = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }));
const Large = Schema.Int.check(Schema.isBetween({ minimum: 1_001, maximum: 700_000 }));
const limit = 1_000;

tests(declarations, {
  "a-copy-past-the-limit-is-never-loaded": property(
    { small: Small, large: Large },
    ({ small, large }) =>
      Effect.gen(function* () {
        const repository = { characters: small, commit: "a" };
        const grown = { characters: large, commit: "b" };
        const oversized = yield* readBeside({ copy: grown, repository, limit });
        expect(oversized).toMatchObject({ commit: "a", largestLoaded: 0 });
        const swapped = yield* readBeside({
          copy: { characters: small, commit: "a" },
          savedMeanwhile: grown,
          repository,
          limit,
        });
        expect(swapped.commit).toBe("a");
        expect(swapped.largestLoaded).toBeLessThanOrEqual(limit);
      }),
  ),
  "an-outdated-copy-is-forgotten": property({ small: Small }, ({ small }) =>
    Effect.gen(function* () {
      const repository = { characters: small, commit: "a" };
      const current = { characters: small, commit: "a" };
      expect(yield* readBeside({ copy: current, repository, limit })).toMatchObject({
        commit: "a",
        forgotten: false,
      });
      const behind = { characters: small, commit: "b" };
      expect(yield* readBeside({ copy: behind, repository, limit })).toMatchObject({
        forgotten: true,
      });
    }),
  ),
});
