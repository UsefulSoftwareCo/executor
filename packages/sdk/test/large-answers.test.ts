import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  answerThrough,
  manyTools,
  originalsWhileSharing,
  readBothWays,
  savedInPieces,
} from "../testing/large-answers.ts";
import declarations from "./large-answers.verifies.ts";

const between = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));
const damaged = [
  '{"a":[1,2',
  '{"a":[1,2}]',
  '{"a":1,}',
  '{"a" 1}',
  "{1:2}",
  '[1,2]"x"',
  "[1 2]",
  "[tru]",
  '["\\',
  "",
  "]",
];

tests(declarations, {
  "read-in-parts": property(
    {
      value: Schema.Json,
      more: Schema.Array(Schema.String),
      damage: Schema.Literals(["none", ...damaged]),
      partLength: between(1, 40),
      limit: between(1, 60),
      spaces: between(0, 2),
    },
    ({ value, more, damage, partLength, limit, spaces }) =>
      Effect.gen(function* () {
        const whole = {
          ok: true,
          value: { tools: [value, ...more, '\\"', "\\"], n: [-1.5e3, null] },
        };
        const text = `${JSON.stringify(whole, undefined, spaces)}${damage === "none" ? "\n " : ""}`;
        const read = yield* readBothWays(
          damage === "none" ? text : `[${text},${damage}`,
          partLength,
          limit,
        );
        expect(read.inParts).toEqual(read.whole);
        if (damage === "none")
          expect(JSON.stringify(read.inParts)).toBe(JSON.stringify(read.whole));
        const alone = yield* readBothWays(
          damage === "none" ? '{"__proto__":{"a":[1]},"a":1,"a":2}' : damage,
          partLength,
          limit,
        );
        expect(JSON.stringify(alone.inParts)).toBe(JSON.stringify(alone.whole));
      }),
    { runs: 200 },
  ),
  "answers-in-any-form": property(
    {
      chars: Schema.Literals([10, 1_200_000, 8_400_000]),
      form: Schema.Literals(["text", "body", "parts"]),
    },
    ({ chars, form }) =>
      Effect.gen(function* () {
        const value = {
          tools: Array.from({ length: 40 }, (_, index) => ({
            name: `tool_${index}`,
            description: "é😀 ".repeat(Math.ceil(chars / 160)),
          })),
        };
        const answer = yield* answerThrough(
          value,
          form === "text" ? undefined : form === "body" ? true : "parts",
        );
        expect(answer.sent).toBe(chars < 1_000_000 ? "text" : form);
        expect(answer.value).toEqual(value);
      }),
    {
      runs: 4,
      regressions: {
        "very large, in parts": { chars: 8_400_000, form: "parts" },
        "large, in parts": { chars: 1_200_000, form: "parts" },
        "large, packed whole": { chars: 1_200_000, form: "body" },
      },
    },
  ),
  "saved-in-pieces": property(
    { tools: between(0, 60), definitions: between(0, 4), words: between(0, 2_000) },
    ({ tools, definitions, words }) =>
      Effect.gen(function* () {
        const listing = () => manyTools(tools, definitions, words);
        const saved = yield* savedInPieces(listing);
        expect(saved.items).toEqual(listing().items);
        expect(saved.served).toEqual(listing().items);
        expect(saved.routers).toEqual(listing().routers);
        expect(saved.itemChars).toEqual(saved.counted);
        expect(saved.kept).toBe(true);
        expect(saved.pieces).toBeGreaterThanOrEqual(Math.floor(saved.chars / 300_000));
      }),
    {
      runs: 25,
      regressions: { "several pieces": { tools: 60, definitions: 4, words: 2_000 } },
    },
  ),
  "originals-are-let-go": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* originalsWhileSharing).toEqual({ emptied: 0, shared: 400, kept: 0 });
      }),
    { runs: 1 },
  ),
});
