import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { millisToNextRead } from "@executor-js/ui/contracts/polling";
import { Arbitrary, Effect, Schema } from "effect";
import declarations from "./idle-reads.verifies.ts";

const quietConnectionCloses = 29_000;
const lateTimer = 1_000;
const activeReads = 5_000;

tests(declarations, {
  "read-again-before-the-connection-closes": property(
    {
      answered: Arbitrary.schema(
        Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4_102_444_800_000 })),
      ),
    },
    ({ answered }) =>
      Effect.sync(() => {
        const quiet = millisToNextRead(answered);
        expect(quiet).toBeGreaterThan(0);
        expect(quiet).toBeLessThan(quietConnectionCloses - lateTimer);
        expect((answered + quiet) % activeReads).toBe(0);
      }),
    { runs: 1_000 },
  ),
});
