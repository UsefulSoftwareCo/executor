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
import { adaptMcpTool } from "../src/implementation/mcp-tools.ts";
import declarations from "./json-schema-draft.verifies.ts";

type Fields = Readonly<Record<string, Schema.Json>>;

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
  "plain-id-names-a-schema-only-in-draft-4": property(
    {
      draft: Schema.Literals(["draft-06", "draft-07", "draft/2019-09", "draft/2020-12", "none"]),
      id: Schema.String,
    },
    ({ draft, id }) =>
      Effect.gen(function* () {
        const dialect =
          draft === "none" ? {} : { $schema: `https://json-schema.org/${draft}/schema` };
        const branch = (field: string) => ({
          id,
          type: "object",
          properties: { id: { type: "string" }, value: { $ref: `#/definitions/${field}` } },
          required: ["id", "value"],
          example: { id },
        });
        const document = {
          ...dialect,
          id,
          oneOf: [branch("Text"), branch("Count")],
          definitions: { Text: { id, type: "string" }, Count: { id, type: "number" } },
        };
        const compiled = yield* Effect.exit(compileJsonSchemaDecoder(document));
        expect(Exit.isSuccess(compiled)).toBe(true);
        const imported = jsonSchema(document);
        expect(yield* jsonSchemaDocument(decoderOf(imported))).toEqual(document);
        const published = yield* jsonSchemaDocument(decoderOf(object({ value: imported })));
        const { $defs, schemas } = combineJsonSchemas([document], (i) => `#/anyOf/${i}`);
        const direct = Schema.is(yield* compiled);
        const nested = Schema.is(yield* compileJsonSchemaDecoder(published));
        const combined = Schema.is(
          yield* compileJsonSchemaDecoder({
            ...($defs === undefined ? {} : { $defs }),
            anyOf: schemas,
          }),
        );
        for (const [value, valid] of [
          [{ id: "a", value: "text" }, true],
          [{ id: "a", value: 1 }, true],
          [{ id: "a", value: true }, false],
          [{ value: "text" }, false],
          [{ id: 1, value: "text" }, false],
        ] as const) {
          expect(direct(value)).toBe(valid);
          expect(nested({ value })).toBe(valid);
          expect(combined(value)).toBe(valid);
        }
        const identified = (keyword: string, dialect: string) =>
          compileJsonSchemaDecoder({
            $schema: `https://json-schema.org/${dialect}/schema`,
            [keyword]: "https://example.com/root",
            properties: { name: { $ref: "https://example.com/name" } },
            definitions: { Name: { [keyword]: "https://example.com/name", type: "string" } },
          });
        for (const accepts of [
          Schema.is(yield* identified("id", "draft-04")),
          Schema.is(yield* identified("$id", draft === "none" ? "draft/2020-12" : draft)),
        ]) {
          expect(accepts({ name: "Ada" })).toBe(true);
          expect(accepts({ name: 1 })).toBe(false);
        }
      }),
  ),
  "plain-id-kept-when-referenced": property(
    {
      draft: Schema.Literals(["draft-06", "draft-07", "draft/2019-09", "draft/2020-12", "none"]),
    },
    ({ draft }) =>
      Effect.gen(function* () {
        const text = "https://example.com/text";
        const referring = (name: Fields, definition: Fields, root: Fields = {}) => ({
          ...(draft === "none" ? {} : { $schema: `https://json-schema.org/${draft}/schema` }),
          ...root,
          type: "object",
          properties: { name },
          required: ["name"],
          definitions: { Text: { ...definition, type: "string" } },
        });
        for (const document of [
          referring({ $ref: text }, { id: text }),
          referring({ $ref: "#text" }, { id: "#text" }),
          referring({ $ref: "text" }, { id: "text" }, { id: "https://example.com/root" }),
          referring({ $ref: `${text}#/definitions/Text` }, {}, { id: text }),
          referring(
            {
              id: text,
              allOf: [{ $ref: "#/definitions/Own" }],
              definitions: { Own: { type: "string" } },
            },
            {},
          ),
        ]) {
          const compiled = yield* Effect.exit(compileJsonSchemaDecoder(document));
          expect(Exit.isSuccess(compiled)).toBe(true);
          const direct = Schema.is(yield* compiled);
          const fields = yield* jsonSchemaDocument(
            decoderOf(object({ value: jsonSchema(document) })),
          );
          const nested = Schema.is(yield* compileJsonSchemaDecoder(fields));
          const remote = yield* adaptMcpTool(
            {
              check: Effect.die("not checked"),
              list: Effect.die("not listed"),
              call: (_name, structuredContent) =>
                Effect.succeed({ content: [], structuredContent }),
              read: () => Effect.die("not read"),
            },
            { name: "greet", inputSchema: document, outputSchema: document },
          );
          const input = Schema.is(remote.input);
          const output = Schema.is(remote.output);
          for (const [name, valid] of [
            ["Ada", true],
            [1, false],
          ] as const) {
            const value = { name };
            expect(direct(value)).toBe(valid);
            expect(nested({ value })).toBe(valid);
            expect(input(value)).toBe(valid);
            expect(output({ content: [], structuredContent: value })).toBe(valid);
          }
        }
      }),
  ),
});
