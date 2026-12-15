import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { compileJsonSchemaDecoder } from "../src/implementation/schema.ts";
import declarations from "./json-schema-draft.verifies.ts";

const accepts = (document: Record<string, unknown>, value: unknown) =>
  Effect.map(compileJsonSchemaDecoder(document as never), (decoder) =>
    Schema.is(decoder as Schema.Decoder<unknown>)(value),
  );

const spelled = (scheme: string, path: string, hash: boolean) =>
  `${scheme}://json-schema.org/${path}${hash ? "#" : ""}`;

tests(declarations, {
  "declared-draft-rules-apply-to-every-spelling": property(
    {
      scheme: Schema.Literals(["http", "https"]),
      hash: Schema.Boolean,
      draft7: Schema.Literals(["draft-06/schema", "draft-07/schema"]),
    },
    ({ scheme, hash, draft7 }) =>
      Effect.gen(function* () {
        const siblingOfRef = {
          $schema: spelled(scheme, draft7, hash),
          type: "object",
          properties: { name: { $ref: "#/definitions/Name", type: "number" } },
          definitions: { Name: { type: "string" } },
        };
        expect(yield* accepts(siblingOfRef, { name: "Ada" })).toBe(true);
        expect(yield* accepts(siblingOfRef, { name: 1 })).toBe(false);

        const exclusive = {
          $schema: spelled(scheme, "draft-04/schema", hash),
          type: "object",
          properties: { ratio: { type: "number", minimum: 0, exclusiveMinimum: true } },
        };
        expect(yield* accepts(exclusive, { ratio: 0.5 })).toBe(true);
        expect(yield* accepts(exclusive, { ratio: 0 })).toBe(false);
      }),
  ),
});
