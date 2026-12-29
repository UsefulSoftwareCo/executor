import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { readTogether } from "../testing/shared-skill-loads.ts";
import declarations from "./shared-skill-loads.verifies.ts";

const Readers = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 6 }));
const nobody = 99;
const apart = [
  expect.stringMatching(/^another version, /),
  expect.stringMatching(/^another organization, /),
];

tests(declarations, {
  "overlapping-reads-share-one-load": property(
    {
      readers: Readers,
      refused: Schema.Array(Readers),
      leaves: Schema.Literals([nobody, 1]),
      otherRevision: Schema.Literals([nobody, 2]),
    },
    ({ readers, refused, leaves, otherRevision }) =>
      Effect.gen(function* () {
        const result = yield* readTogether({
          first: "answers",
          readers,
          refused: new Set(refused),
          changed: false,
          leaves,
          otherRevision,
        });
        const indexes = Array.from({ length: readers }, (_, index) => index + 1);

        expect(result.others).toEqual(
          indexes.map((index) =>
            refused.includes(index) || index === leaves || index === otherRevision
              ? "refused"
              : "one, load 1",
          ),
        );
        expect(result.checked).toEqual(new Set(indexes.filter((index) => index !== leaves)));
        expect(result.loads).toBe(
          otherRevision !== undefined &&
            readers >= otherRevision &&
            !refused.includes(otherRevision)
            ? 2
            : 1,
        );
        expect(result.left).toBe(0);
        expect(result.apart).toEqual(apart);
      }),
    { runs: 40 },
  ),
  "a-lost-first-load-strands-nobody": property(
    {
      readers: Readers,
      first: Schema.Literals(["fails", "is cancelled", "never ends", "answers"]),
    },
    ({ readers, first }) =>
      Effect.gen(function* () {
        const result = yield* readTogether({
          first,
          readers,
          refused: new Set(),
          changed: first === "answers",
          leaves: nobody,
          otherRevision: nobody,
        });

        expect(result.loadsWhileWaiting).toBe(1);
        expect(result.loads).toBe(first === "fails" ? readers + 1 : 2);
        for (const other of result.others) expect(other).toMatch(/^one, load ([2-9]|\d\d)$/);
        expect(result.left).toBe(0);
        expect(result.apart).toEqual(apart);
      }),
    { runs: 40 },
  ),
});
