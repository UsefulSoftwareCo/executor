import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Exit, Schema } from "effect";
import {
  combineJsonSchemas,
  compileJsonSchemaDecoder,
  decoderOf,
  jsonSchema,
  jsonSchemaDocument,
  object,
} from "../src/implementation/schema.ts";
import declarations from "./json-schema-draft.verifies.ts";

tests(declarations, {
  "declared-draft-rules-apply-to-every-spelling": property(
    { scheme: Schema.Literals(["http", "https"]), hash: Schema.Boolean },
    ({ scheme, hash }) =>
      Effect.gen(function* () {
        const spelled = (path: string) =>
          `${scheme}://json-schema.org/${path}/schema${hash ? "#" : ""}`;
        for (const draft of ["draft-06", "draft-07", "draft/2019-09", "draft/2020-12", "unknown"]) {
          const siblingOfRef = {
            $schema: spelled(draft),
            type: "object",
            properties: { name: { $ref: "#/definitions/Name", type: "number" } },
            definitions: { Name: { type: "string" } },
          };
          const direct = Schema.is(yield* compileJsonSchemaDecoder(siblingOfRef));
          const fields = object({ value: jsonSchema(siblingOfRef) });
          const published = yield* jsonSchemaDocument(decoderOf(fields));
          const accepts = Schema.is(yield* compileJsonSchemaDecoder(published));
          const ignoresSibling = draft === "draft-06" || draft === "draft-07";
          for (const name of ["Ada", 1]) {
            const expected = ignoresSibling && name === "Ada";
            expect(direct({ name })).toBe(expected);
            expect(accepts({ value: { name } })).toBe(expected);
          }
        }
        for (const allowed of [true, false]) {
          const tuple = {
            $schema: spelled("draft-07"),
            type: "array",
            items: [allowed],
            uniqueItems: allowed,
            contains: { $ref: "#/items/0" },
          };
          const direct = Schema.is(yield* compileJsonSchemaDecoder(tuple));
          const fields = object({ value: jsonSchema(tuple) });
          const published = yield* jsonSchemaDocument(decoderOf(fields));
          const accepts = Schema.is(yield* compileJsonSchemaDecoder(published));
          expect(direct([1])).toBe(allowed);
          expect(accepts({ value: [1] })).toBe(allowed);
          expect(accepts({ value: [1, 1] })).toBe(false);
        }
        const exclusive = {
          $schema: spelled("draft-04"),
          type: "object",
          properties: { ratio: { type: "number", minimum: 0, exclusiveMinimum: true } },
        };
        const direct = Schema.is(yield* compileJsonSchemaDecoder(exclusive));
        const imported = jsonSchema(exclusive);
        const fields = object({ value: imported });
        const published = yield* jsonSchemaDocument(decoderOf(fields));
        expect(yield* jsonSchemaDocument(decoderOf(imported))).toEqual(exclusive);
        const { schemas } = combineJsonSchemas([exclusive], (i) => `#/anyOf/${i}`);
        const combined = Schema.is(yield* compileJsonSchemaDecoder({ anyOf: schemas }));
        const accepts = Schema.is(yield* compileJsonSchemaDecoder(published));
        for (const ratio of [0.5, 0]) {
          expect(direct({ ratio })).toBe(ratio > 0);
          expect(combined({ ratio })).toBe(ratio > 0);
          expect(accepts({ value: { ratio } })).toBe(ratio > 0);
        }
      }),
  ),
  "draft-2020-plain-id-ignored": property(
    { dialect: Schema.Literals(["draft/2019-09", "draft/2020-12"]) },
    ({ dialect }) =>
      Effect.gen(function* () {
        const base = `https://json-schema.org/${dialect}/schema`;
        const duplicate = {
          $schema: base,
          type: "object",
          properties: {
            monitor: {
              oneOf: [
                {
                  id: "https://github.com/UrlMonitor",
                  type: "object",
                  properties: { url: { type: "string" } },
                  required: ["url"],
                },
                {
                  id: "https://github.com/UrlMonitor",
                  type: "object",
                  properties: { pattern: { type: "string" } },
                  required: ["pattern"],
                },
              ],
            },
          },
        };
        const compiled = yield* Effect.exit(compileJsonSchemaDecoder(duplicate));
        expect(Exit.isSuccess(compiled)).toBe(true);
        if (Exit.isFailure(compiled)) return;
        const accepts = Schema.is(compiled.value);
        expect(accepts({ monitor: { url: "https://example.com" } })).toBe(true);
        expect(accepts({ monitor: { pattern: "ok" } })).toBe(true);
        const combined = yield* Effect.exit(
          Effect.try(() => combineJsonSchemas([duplicate], (index) => `#/anyOf/${index}`)),
        );
        expect(Exit.isSuccess(combined)).toBe(true);
        if (Exit.isFailure(combined)) return;
        expect(combined.value.schemas.length).toBe(1);
        const combinedCompiled = yield* Effect.exit(
          compileJsonSchemaDecoder({ anyOf: combined.value.schemas }),
        );
        expect(Exit.isSuccess(combinedCompiled)).toBe(true);
        if (Exit.isFailure(combinedCompiled)) return;
        const acceptsCombined = Schema.is(combinedCompiled.value);
        expect(acceptsCombined({ monitor: { url: "https://example.com" } })).toBe(true);
        expect(acceptsCombined({ monitor: { pattern: "ok" } })).toBe(true);

        const propertyIdPreserved = {
          $schema: base,
          type: "object",
          properties: {
            id: { type: "string", pattern: "^[a-z]+$" },
            note: { type: "string" },
          },
          required: ["id"],
        };
        const idShape = Schema.is(yield* compileJsonSchemaDecoder(propertyIdPreserved));
        expect(idShape({ id: "abc", note: "x" })).toBe(true);
        expect(idShape({ id: "123", note: "x" })).toBe(false);
        expect(idShape({ note: "x" })).toBe(false);

        const dataIdPreserved = {
          $schema: base,
          type: "object",
          properties: {
            event: {
              type: "object",
              properties: { name: { type: "string" } },
              example: { id: "evt_123", name: "signup" },
              default: { id: "evt_000", name: "default" },
              const: { id: "evt_fixed", name: "fixed" },
              enum: [
                { id: "evt_a", name: "a" },
                { id: "evt_b", name: "b" },
              ],
            },
          },
        };
        yield* compileJsonSchemaDecoder(dataIdPreserved);
        const dataRoundTrip = yield* jsonSchemaDocument(decoderOf(jsonSchema(dataIdPreserved)));
        const dataText = JSON.stringify(dataRoundTrip);
        expect(dataText).toContain("evt_123");
        expect(dataText).toContain("evt_000");
        expect(dataText).toContain("evt_fixed");
        expect(dataText).toContain("evt_a");

        const genuineDollarId = {
          $schema: base,
          $id: "https://example.com/root",
          type: "object",
          properties: {
            child: {
              $id: "https://example.com/child",
              type: "object",
              properties: { name: { type: "string" } },
            },
          },
        };
        const acceptsDollarId = Schema.is(yield* compileJsonSchemaDecoder(genuineDollarId));
        expect(acceptsDollarId({ child: { name: "ok" } })).toBe(true);
      }),
  ),
});
