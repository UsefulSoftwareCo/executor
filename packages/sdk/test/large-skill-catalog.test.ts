import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { readLargeSkills } from "../testing/large-skills.ts";
import declarations from "./large-skill-catalog.verifies.ts";

const between = (maximum: number) => Schema.Int.check(Schema.isBetween({ minimum: 2, maximum }));

tests(declarations, {
  "overlapping-reads-share-one-copy": property(
    { readers: between(12), skills: between(6) },
    ({ readers, skills }) =>
      Effect.gen(function* () {
        const { together, unaffected, otherCommandsShare, revision, other, count } =
          yield* readLargeSkills({
            readers,
            skills,
          });
        expect(together).toEqual(
          Array.from({ length: readers }, (_, index) => ({
            text: `notes ${index % skills}`,
            revision,
          })),
        );
        expect(unaffected).toBe(true);
        expect(otherCommandsShare).toBe(false);
        expect(other).toEqual({ text: "tasks 0", sameRevision: false });
        expect(count).toEqual({ stored: 3, evaluated: 0, largeDigests: 2 });
      }),
    { runs: 10 },
  ),
});
