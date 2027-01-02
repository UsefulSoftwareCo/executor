import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  array,
  compileJsonSchemaDecoder,
  decoderOf,
  jsonSchema,
  jsonSchemaDocument,
  literal,
  object,
  record,
  strictObject,
  string,
} from "../src/implementation/schema.ts";
import type { JsonObject } from "../src/contracts/schema.ts";
import declarations from "./json-schema-fields.verifies.ts";

tests(declarations, {
  "optional-and-defaulted": property(
    { label: Schema.String, note: Schema.String },
    ({ label, note }) =>
      Effect.gen(function* () {
        const fields = object({
          note: string().optional(),
          label: string().default(label),
          nullable: literal(null).optional(),
        });
        const document = yield* jsonSchemaDocument(decoderOf(fields));
        expect(document.required).toBeUndefined();
        expect(document.properties).toEqual({
          note: { type: "string" },
          label: { type: "string", default: label },
          nullable: { type: "null" },
        });
        const accepts = Schema.is(yield* compileJsonSchemaDecoder(document));
        for (const input of [{}, { note, label: "memo" }, { nullable: null }]) {
          expect(accepts(input)).toBe(true);
          expect(fields.parse(input)).toEqual({ label, ...input });
        }
        for (const input of [{ note: null }, { label: null }]) {
          expect(accepts(input)).toBe(false);
          expect(() => fields.parse(input)).toThrow();
        }
      }),
  ),
  "nested-documents": property(
    { key: Schema.Literals(["paint", "color/#~", "a b", "tint%"]) },
    ({ key }) =>
      Effect.gen(function* () {
        const colors = { type: "string", enum: ["red", "blue"] };
        const color = jsonSchema(colors);
        const ref = (type: string) =>
          jsonSchema({ $ref: "#/$defs/Value", $defs: { Value: { type } } });
        const ratio = jsonSchema({
          $schema: "http://json-schema.org/draft-04/schema#",
          $ref: "#/definitions/Value",
          definitions: {
            Value: {
              type: "number",
              minimum: -1,
              exclusiveMinimum: false,
              maximum: 0,
              exclusiveMaximum: true,
            },
          },
        });
        const name = jsonSchema({
          $schema: "https://json-schema.org/draft-07/schema",
          $ref: "#/items/0",
          type: "number",
          items: [{ type: "string" }],
        });
        const fields = object({
          nested: color,
          accent: color.optional(),
          background: color.default("blue"),
          [key]: array(object({ values: record(ref("number")), name: ref("string") })),
          ratios: record(ratio),
          names: array(name).optional(),
        });
        const document = yield* jsonSchemaDocument(decoderOf(fields));
        expect(document.properties).toMatchObject({
          nested: colors,
          accent: colors,
          background: { ...colors, default: "blue" },
          ratios: {
            additionalProperties: {
              definitions: { Value: { type: "number", minimum: -1, exclusiveMaximum: 0 } },
            },
          },
        });
        expect(document.properties).not.toHaveProperty("ratios.additionalProperties.$schema");
        expect(document.properties).not.toHaveProperty("names.items.$schema");
        expect(document.properties).toHaveProperty("names.items.$ref");
        expect(document.properties).not.toHaveProperty("names.items.type");
        expect(document.properties).not.toHaveProperty(
          "ratios.additionalProperties.definitions.Value.exclusiveMinimum",
        );
        expect(yield* jsonSchemaDocument(decoderOf(color))).toEqual(colors);
        const accepts = Schema.is(yield* compileJsonSchemaDecoder(document));
        const valid = {
          nested: "red",
          [key]: [{ values: { x: 1 }, name: "Ada" }],
          ratios: { low: -1, high: -0.5 },
          names: ["Ada"],
        };
        expect(accepts(valid)).toBe(true);
        expect(fields.parse(valid)).toEqual({ ...valid, background: "blue" });
        for (const input of [
          { ...valid, ratios: { low: -1.5 } },
          { ...valid, ratios: { high: 0 } },
          { ...valid, names: [1] },
          { ...valid, nested: "green" },
          { ...valid, accent: null },
          { ...valid, background: "green" },
          { ...valid, [key]: [{ values: { x: "1" }, name: "Ada" }] },
          { ...valid, [key]: [{ values: { x: 1 }, name: 2 }] },
        ]) {
          expect(accepts(input)).toBe(false);
          expect(() => fields.parse(input)).toThrow();
        }
      }),
  ),
  "strict-fields": property(
    { label: Schema.String },
    ({ label }) =>
      Effect.gen(function* () {
        const fields = strictObject({
          note: string().optional(),
          label: string().default(label),
        });
        const document = yield* jsonSchemaDocument(decoderOf(fields));
        expect(document.additionalProperties).toBe(false);
        expect(document.properties).toEqual({
          note: { type: "string" },
          label: { type: "string", default: label },
        });
        const accepts = Schema.is(yield* compileJsonSchemaDecoder(document));
        expect(accepts({ label: "memo" })).toBe(true);
        expect(accepts({ note: "n", label: "memo" })).toBe(true);
        // Declared fields parse as usual; undeclared keys are rejected by the document
        // gate (naming them) while the handler-boundary parse keeps omitting them.
        expect(fields.parse({ label: "memo", extraneous: true })).toEqual({ label: "memo" });
        for (const input of [{ extraneous: true }, { label: "memo", extraneous: true }]) {
          expect(accepts(input)).toBe(false);
        }
        // A strict object carrying an imported document stays closed around it.
        const colors = { type: "string", enum: ["red", "blue"] };
        const mixed = strictObject({ color: jsonSchema(colors), note: string().optional() });
        const mixedDocument = yield* jsonSchemaDocument(decoderOf(mixed));
        expect(mixedDocument.additionalProperties).toBe(false);
        const mixedProperties = mixedDocument.properties;
        expect(mixedProperties === null || mixedProperties === undefined).toBe(false);
        expect((mixedProperties as JsonObject).color).toEqual(colors);
        const acceptsMixed = Schema.is(yield* compileJsonSchemaDecoder(mixedDocument));
        expect(acceptsMixed({ color: "red" })).toBe(true);
        expect(acceptsMixed({ color: "red", junk: 1 })).toBe(false);
        expect(acceptsMixed({ color: "green" })).toBe(false);
        // The non-strict builder keeps its document open and its parser omitting.
        const lenient = object({ note: string().optional() });
        const lenientDocument = yield* jsonSchemaDocument(decoderOf(lenient));
        expect(lenientDocument.additionalProperties).toBe(true);
        expect(Schema.is(yield* compileJsonSchemaDecoder(lenientDocument))({ junk: 1 })).toBe(true);
      }),
  ),
});
