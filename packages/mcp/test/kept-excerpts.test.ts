import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { programKeepingExcerpts } from "../testing/kept-excerpts.ts";
import declarations from "./kept-excerpts.verifies.ts";

const excerpts = [
  "text.slice(100, 400)",
  "text.substring(100, 400)",
  "text.slice(100, 400).trim()",
  "text.match(/(?:\\d+ ){40}/)[0]",
  "text.match(/(?:\\d+ ){40}/g)[0].slice(0, 80)",
  "/(?<found>(?:\\d+ ){40})/.exec(text).groups.found",
  "[...text.matchAll(/(?:\\d+ ){40}/g)][0][0]",
  "text.split('1 2')[0].slice(0, 80)",
  "(() => { let rest = text; while (rest.length > 80) rest = rest.slice(0, Math.ceil(rest.length * 0.6)); return rest; })()",
];

tests(declarations, {
  "let-the-text-go": property(
    { characters: Schema.Literals([1_000_000, 2_000_000]) },
    ({ characters }) =>
      Effect.forEach(excerpts, (excerpt) =>
        Effect.gen(function* () {
          const { textsHeld, answer } = yield* programKeepingExcerpts(excerpt, 6, characters);
          expect(answer).toContain("1 1 1 1 1 1");
          expect(answer).toContain("6 6 6 6 6 6");
          expect(textsHeld, excerpt).toBeLessThan(2);
        }),
      ),
    { runs: 1 },
  ),
});
