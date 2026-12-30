import { JsonSchema, Predicate } from "effect";

const mapKeywords = new Set(["$defs", "properties", "patternProperties", "dependentSchemas"]);
const arrayKeywords = new Set(["allOf", "anyOf", "oneOf", "prefixItems"]);
const schemaKeywords = new Set([
  "not",
  "additionalProperties",
  "propertyNames",
  "unevaluatedProperties",
  "items",
  "contains",
  "unevaluatedItems",
  "if",
  "then",
  "else",
  "contentSchema",
]);

export interface FromOpenApiOptions {
  readonly onReference?: ((reference: string) => void) | undefined;
}

const visit = (node: unknown, onReference: (reference: string) => void): void => {
  if (!Predicate.isObject(node) || Array.isArray(node)) return;
  for (const [key, value] of Object.entries(node)) {
    if (mapKeywords.has(key)) {
      if (Predicate.isObject(value) && !Array.isArray(value))
        for (const child of Object.values(value)) visit(child, onReference);
    } else if (arrayKeywords.has(key)) {
      if (Array.isArray(value)) for (const child of value) visit(child, onReference);
    } else if (schemaKeywords.has(key)) visit(value, onReference);
  }
  if (typeof node.$ref === "string") onReference(node.$ref);
  if (typeof node.$dynamicRef === "string") onReference(node.$dynamicRef);
};

/**
 * `JsonSchema.fromSchemaOpenApi3_1` with the reference hook today's format adds to Effect by a
 * patch: each `$ref` and `$dynamicRef` in a schema position is observed, before conversion and in
 * the order Effect's own traversal reaches them, through the same keywords Effect treats as
 * subschemas. Examples and defaults are not visited, and the hook's exceptions propagate.
 */
export const fromSchemaOpenApi3_1 = (
  schema: JsonSchema.JsonSchema,
  options?: FromOpenApiOptions,
): JsonSchema.Document<"draft-2020-12"> => {
  if (options?.onReference !== undefined) visit(schema, options.onReference);
  return JsonSchema.fromSchemaOpenApi3_1(schema);
};
