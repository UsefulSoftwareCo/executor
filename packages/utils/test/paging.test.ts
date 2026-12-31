import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Exit, Schema } from "effect";
import { PagingStalled, pageProgress } from "../src/paging.ts";
import declarations from "./paging.verifies.ts";

const Length = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5_000 }));

export default tests(declarations, {
  "repeated-cursor-stops": property(
    { length: Length, back: Length },
    ({ length, back }) =>
      Effect.gen(function* () {
        const progress = pageProgress("test items");
        yield* Effect.forEach(
          Array.from({ length }, (_, page) => `cursor-${page}`),
          progress,
          { discard: true },
        );
        yield* progress(undefined);
        const repeated = `cursor-${(back - 1) % length}`;
        expect(yield* Effect.exit(progress(repeated))).toEqual(
          Exit.fail(new PagingStalled({ listing: "test items" })),
        );
        yield* pageProgress("test items")(repeated);
      }),
    { runs: 50 },
  ),
});
