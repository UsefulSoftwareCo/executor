import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { downloadsThenReconnects } from "../testing/download-burst.ts";
import declarations from "./download-burst.verifies.ts";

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

tests(declarations, {
  "fits-the-session": property(
    {},
    () =>
      Effect.gen(function* () {
        const seen = yield* downloadsThenReconnects(15, 5.6 * megabyte, 600, cloudSession);
        expect(seen).toMatchObject({ ran: 15, whole: 15, listed: 600 });
        expect(seen.largestPiece).toBeLessThanOrEqual(65_536);
        expect(seen.held).toBeGreaterThan(5 * megabyte);
        expect(seen.left).toBe(0);
        expect(seen.most / megabyte).toBeLessThan(95);
      }),
    { runs: 1 },
  ),
  "different-files-fit-too": property(
    {},
    () =>
      Effect.gen(function* () {
        const seen = yield* downloadsThenReconnects(
          30,
          2.9 * megabyte,
          0,
          cloudSession,
          "different files",
        );
        expect(seen).toMatchObject({ ran: 30, whole: 30, left: 0 });
        expect(seen.most / megabyte).toBeLessThan(75);
      }),
    { runs: 1 },
  ),
});
