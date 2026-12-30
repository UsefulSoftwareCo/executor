import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { answeredPage } from "../testing/tool-page-response.ts";
import declarations from "./tool-page-response.verifies.ts";

const between = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));
tests(declarations, {
  "same-answer": property(
    { tools: between(0, 300), words: between(1, 1_500) },
    ({ tools, words }) =>
      Effect.gen(function* () {
        const answer = yield* answeredPage(tools, words);
        expect(answer.text).toBe(answer.whole);
        expect(answer.status).toBe(200);
        expect(answer.contentType).toBe("application/json");
        expect(answer.contentLength).toBe(`${answer.bytes}`);
      }),
    {
      runs: 20,
      regressions: { empty: { tools: 0, words: 1 }, large: { tools: 300, words: 1_500 } },
    },
  ),
});
