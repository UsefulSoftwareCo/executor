import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Exit, Schema } from "effect";
import {
  declaredFields,
  maxDeclaredEntries,
  maxFieldSteps,
} from "../src/implementation/declared-fields.ts";
import declarations from "./declared-fields.verifies.ts";

tests(declarations, {
  "undeclared-names": property(
    {
      key: Schema.Union([Schema.String, Schema.Int]),
      other: Schema.String.check(Schema.isPattern(/^[a-z]{1,8}$/u)),
    },
    ({ key, other }) =>
      Effect.sync(() => {
        const fields = (rule: object) => ({
          type: "object",
          properties: { key: { type: "string", minLength: 2, ...rule } },
          required: ["key"],
          additionalProperties: false,
        });
        const read = (rule: object, value: unknown) =>
          Schema.decodeUnknownExit(declaredFields(fields(rule), value))(value);
        for (const value of [{ key }, { key, [`${other}.x`]: "more" }, { [other]: key }]) {
          const plain = read({}, value);
          const patterned = read({ pattern: "^[0-9]{30}$" }, value);
          expect(Exit.isSuccess(patterned)).toBe(Exit.isSuccess(plain));
          if (Exit.isSuccess(plain) && Exit.isSuccess(patterned))
            expect(patterned.value).toEqual(plain.value);
        }
        for (const names of [
          { patternProperties: { "^x_": { type: "string" } } },
          { propertyNames: { pattern: "^x_" } },
        ])
          expect(() => declaredFields({ ...fields({}), ...names }, {})).toThrow();
      }),
  ),
  "counted-steps": property(
    { words: Schema.Array(Schema.String).check(Schema.isMaxLength(5)), other: Schema.Int },
    ({ words, other }) =>
      Effect.sync(() => {
        const next = { $ref: "#/$defs/next" };
        const document = {
          type: "object",
          properties: { word: { type: "string" }, next, list: { type: "array", items: next } },
          $defs: {
            next: {
              anyOf: [
                { type: "string" },
                { type: "object", properties: { next }, required: ["next"] },
              ],
            },
          },
        };
        const read = (value: unknown) =>
          Exit.isSuccess(Schema.decodeUnknownExit(declaredFields(document, value))(value));
        const chain = (last: string | number) =>
          words.reduce<unknown>((inner) => ({ next: inner }), last);
        expect(read({ next: chain("last"), list: words, more: { words } })).toBe(true);
        expect(read({ next: chain(other) })).toBe(false);
        expect(read({ list: Array.from({ length: 2_000 }, () => "word") })).toBe(true);
        expect(read({ word: "word", more: Array.from({ length: 30_000 }, () => other) })).toBe(
          true,
        );
        expect(() => read({ list: Array.from({ length: maxFieldSteps }, () => "word") })).toThrow(
          `${maxFieldSteps} steps`,
        );
        const names = Array.from({ length: maxDeclaredEntries }, (_, index) => `field ${index}`);
        const choice = { type: "object", properties: { word: { enum: [...names, ...words] } } };
        expect(() => declaredFields(choice, { word: "field 1" })).not.toThrow();
        expect(() => declaredFields({ ...choice, required: names }, {})).toThrow(
          `${maxDeclaredEntries} entries`,
        );
        const word = { $ref: "#/$defs/word" };
        const endless = { type: "object", properties: { word }, $defs: { word } };
        expect(() => declaredFields(endless, {})).not.toThrow();
        expect(() => declaredFields(endless, { word: other })).toThrow(`${maxFieldSteps} steps`);
      }),
  ),
});
