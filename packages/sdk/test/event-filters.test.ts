import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { checkFilters } from "../src/implementation/event-filters.ts";
import declarations from "./event-filters.verifies.ts";

const Small = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4 }));
const Value = Schema.Union([
  Schema.Literals(["", "a", "é", "ab", "😀😀", "abcde", true, false, 0.5]),
  Small,
]);
const Field = Schema.Struct({
  type: Schema.optionalKey(Schema.Literals(["string", "number", "integer", "boolean"])),
  enum: Schema.optionalKey(Schema.Array(Value).check(Schema.isMinLength(1))),
  const: Schema.optionalKey(Value),
  minLength: Schema.optionalKey(Small),
  maxLength: Schema.optionalKey(Small),
  minimum: Schema.optionalKey(Small),
  exclusiveMaximum: Schema.optionalKey(Small),
  multipleOf: Schema.optionalKey(Schema.Literals([0.5, 2])),
});
type Field = typeof Field.Type;

type Value = typeof Value.Type;

const isType = (value: Value, type: Field["type"]) =>
  type === undefined || (type === "integer" ? Number.isInteger(value) : typeof value === type);

const passes = (field: Field, value: Value) =>
  isType(value, field.type) &&
  (field.enum === undefined || field.enum.includes(value)) &&
  (field.const === undefined || field.const === value) &&
  (typeof value !== "string" ||
    ([...value].length >= (field.minLength ?? 0) && [...value].length <= (field.maxLength ?? 9))) &&
  (typeof value !== "number" ||
    (value >= (field.minimum ?? 0) &&
      value < (field.exclusiveMaximum ?? 9) &&
      (field.multipleOf === undefined || Number.isInteger(value / field.multipleOf))));

const conditional = (...schemas: ReadonlyArray<unknown>) =>
  Object.fromEntries(["if", "then", "else"].map((keyword, index) => [keyword, schemas[index]]));

tests(declarations, {
  "values-fit": property({ one: Field, other: Field, value: Value }, ({ one, other, value }) =>
    Effect.sync(() => {
      const [first, second] = [passes(one, value), passes(other, value)];
      const text = { type: "string" };
      for (const [field, expected] of [
        [one, first],
        [{ $ref: "#/$defs/one" }, first],
        [{ allOf: [one, { $ref: "#/$defs/a~1b" }] }, first && second],
        [{ anyOf: [one, other] }, first || second],
        [{ oneOf: [one, other] }, first !== second],
        [{ not: one }, !first],
        [conditional(one, other, text), first ? second : typeof value === "string"],
      ] as const) {
        const filters = {
          type: "object",
          properties: { word: field, size: { type: "integer" } },
          required: ["word", "size"],
          $defs: { one, "a/b": other },
        };
        expect(checkFilters(filters, { word: value }), JSON.stringify(field)).toBe(
          expected ? "fits" : "refused",
        );
        expect(checkFilters(filters, {})).toBe("fits");
        expect(checkFilters(filters, { word: value, size: 1 })).toBe(expected ? "fits" : "refused");
        expect(checkFilters(filters, { word: value, size: "1" })).toBe("refused");
      }
    }),
  ),
  "nested-filters": property(
    { word: Schema.String.check(Schema.isMaxLength(20)), size: Schema.Int },
    ({ word, size }) =>
      Effect.sync(() => {
        const tree = {
          type: "object",
          properties: { word: { anyOf: [{ type: "string" }, { $ref: "#" }] } },
        };
        expect(checkFilters(tree, { word })).toBe("fits");
        expect(checkFilters(tree, { word: size })).toBe("refused");
        const endless = { type: "object", properties: { word: { $ref: "#/properties/word" } } };
        expect(checkFilters(endless, {})).toBe("fits");
        expect(checkFilters(endless, { word })).toBe("over-limit");
        expect(checkFilters({ properties: { word: { enum: size } } }, { word })).toBe(
          "invalid-filters",
        );
      }),
  ),
  "pattern-and-format": property(
    {
      word: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(20)),
      other: Schema.String.check(Schema.isPattern(/^[a-z]{1,8}$/u)),
    },
    ({ word, other }) =>
      Effect.sync(() => {
        const text = { type: "string", minLength: 1 };
        const digits = { ...text, pattern: "^[0-9]{30}$" };
        const mail = { ...text, format: "email" };
        for (const field of [
          digits,
          mail,
          { anyOf: [digits, mail] },
          { oneOf: [digits, mail] },
          { allOf: [text, digits] },
          { type: "string", not: { pattern: "." } },
          conditional(digits, { type: "number" }, text),
        ]) {
          const filters = { type: "object", properties: { word: field } };
          expect(checkFilters(filters, { word }), JSON.stringify(field)).toBe("fits");
          expect(checkFilters(filters, { word: true })).toBe("refused");
          expect(checkFilters(filters, { word, [`${other}.x`]: word })).toBe("refused");
        }
        expect(checkFilters({ properties: { word: digits } }, { word: "" })).toBe("refused");
        const always = { type: "string", not: { if: digits } };
        expect(checkFilters({ properties: { word: always } }, { word })).toBe("refused");
      }),
  ),
});
