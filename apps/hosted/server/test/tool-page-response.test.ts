import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { answeredPage, slowlyReadPage } from "../testing/tool-page-response.ts";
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
  "slow-clients": property(
    { parts: between(0, 4), leaves: Schema.Boolean },
    ({ parts, leaves }) =>
      Effect.gen(function* () {
        const page = yield* slowlyReadPage({ parts, leaves });
        expect(page.room).toHaveLength(2);
        expect(page.room[0]).toBe(page.bytes);
        expect(page.room[1]).toBeLessThan(page.bytes / 2);
        expect(page.endedBefore).toBe(0);
        expect(page.ended).toBe(1);
        expect(page.taken).toBe(parts > 0 || !leaves);
        expect(page.same).toBe(!leaves);
      }),
    {
      runs: 1,
      regressions: { pauses: { parts: 2, leaves: false }, leaves: { parts: 1, leaves: true } },
    },
  ),
});
