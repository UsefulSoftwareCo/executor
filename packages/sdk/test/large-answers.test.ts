import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  answerThrough,
  fileOf,
  hardlyPackable,
  manyTools,
  originalsWhileSharing,
  readBothWays,
  savedInPieces,
  toolCalls,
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
        if (chars > 8_000_000) expect(answer.packedLeft).toBe(0);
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
  "tool-answers-go-by-their-size": property(
    {},
    () =>
      Effect.gen(function* () {
        const answers = [
          { value: "x".repeat(999_000), steps: ["text"] },
          { value: "漢".repeat(499_000), steps: ["text"] },
          { value: "漢".repeat(500_001), steps: ["asked", "parts"] },
          { value: "\ufeff".repeat(1_200_000), steps: ["asked", "parts"] },
          { value: ["x".repeat(17_000_000), "漢"], steps: ["text", "asked"] },
          { value: hardlyPackable(1_200_000), steps: ["text", "asked"] },
        ];
        for (const { value, steps } of answers)
          for (const server of ["new", "before"] as const) {
            const call = yield* toolCalls(value, server);
            const answer = yield* call.answer;
            expect(JSON.stringify(answer) === JSON.stringify(value)).toBe(true);
            expect(call.steps).toEqual(
              server === "new" ? steps : steps.length === 1 ? ["text"] : ["text", "asked"],
            );
          }
      }),
    { runs: 1 },
  ),
  "large-tool-answers-wait-where-they-are-made": property(
    {},
    () =>
      Effect.gen(function* () {
        const file = fileOf(20_000_000);
        const call = toolCalls(file, "new");
        const waiting = [yield* call, yield* call, yield* call];
        for (const { asked, steps } of waiting) {
          expect(yield* asked).toBe(file.length + 22);
          expect(steps).toEqual(["asked"]);
        }
        const oneMore = yield* call;
        yield* oneMore.asked;
        expect(oneMore.steps).toEqual(["parts", "asked"]);
        for (const { answer, steps } of waiting) {
          expect((yield* answer) === file).toBe(true);
          expect(steps).toEqual(["asked", "parts"]);
        }
        const next = yield* call;
        yield* next.asked;
        expect(next.steps).toEqual(["asked"]);
        for (const { answer } of [oneMore, next]) expect((yield* answer) === file).toBe(true);
      }),
    { runs: 1 },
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
