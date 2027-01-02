import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { answerToAClientThatSendsFirst, clientThatSendsOn } from "../testing/unread-upload.ts";
import declarations from "./unread-upload.verifies.ts";

const refusal = expect.stringMatching(/^HTTP\/1\.1 413 [\s\S]*larger than 1 MiB/u);

tests(declarations, {
  "refusal-reaches-a-client-that-sends-first": property(
    {},
    () =>
      Effect.gen(function* () {
        const seen = yield* answerToAClientThatSendsFirst;
        expect(seen).toEqual({ sentWhole: true, answer: refusal });
      }),
    { runs: 1 },
  ),
  "refused-upload-does-not-hold-its-connection": property(
    {},
    () =>
      Effect.gen(function* () {
        const seen = yield* clientThatSendsOn;
        expect(seen).toEqual({ answer: refusal, closed: true });
      }),
    { runs: 1 },
  ),
});
