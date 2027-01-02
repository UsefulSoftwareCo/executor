import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { knownThenTogether } from "../testing/mixed-answers.ts";
import declarations from "./mixed-answers.verifies.ts";

const megabyte = 1_000_000;
const cloudSession = {
  singleBytes: 32 * megabyte,
  memoryBytes: 128 * megabyte,
  copiesWhileAnswering: 3,
  turns: {
    runningBytes: 48 * megabyte,
    copiesWhileArriving: 3,
    answeringBytes: 24 * megabyte,
    waitMillis: 30_000,
    firstMillis: 10_000,
    guessMillis: 5_000,
    longestMillis: 60_000,
    restMillisPerMegabyte: 150,
  },
};
const amongSmall = (megabytes: readonly number[]) =>
  megabytes.flatMap((size) => [size * megabyte, ...Array.from({ length: 5 }, () => 1_000)]);

tests(declarations, {
  "fit-the-session": property(
    {},
    () =>
      Effect.gen(function* () {
        for (const { files, large } of [
          { files: false, large: [16, 22, 29, 2] },
          { files: true, large: [16, 16, 16, 16, 16, 16] },
        ]) {
          const together = amongSmall(large);
          const seen = yield* knownThenTogether(
            { known: amongSmall([2, 2]), together, files },
            cloudSession,
          );
          expect(seen.whole).toBe(together.length);
          expect(seen.most / megabyte).toBeLessThan(100);
        }
      }),
    { runs: 1 },
  ),
});
