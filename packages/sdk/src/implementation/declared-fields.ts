import { JsonSchema, Schema, SchemaRepresentation } from "effect";
import type { JsonObject } from "../contracts/shared.ts";
import { schemaAt } from "./schema-reference.ts";

export const maxDeclaredEntries = 500;
export const maxFieldSteps = 20_000;
const choiceWeight = 0.1;
const entriesPerStep = 100;

const nameRules = ["patternProperties", "propertyNames"];
const samePlace = ["allOf", "anyOf", "oneOf"];

type Node = Readonly<Record<string, unknown>>;

const isNode = (value: unknown): value is Node =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const items = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);

const members = (value: unknown): ReadonlyArray<unknown> =>
  isNode(value) ? Object.values(value) : [];

const sizeOf = (value: unknown) => {
  const waiting = [value];
  let size = 0;
  while (waiting.length > 0) {
    const next = waiting.pop();
    size += typeof next === "string" ? 1 + next.length / entriesPerStep : 1;
    if (typeof next === "object" && next !== null)
      for (const item of Object.values(next)) waiting.push(item);
  }
  return size;
};

const withinLimits = (document: JsonObject, fields: unknown) => {
  let entries = 0;
  const following = new Set<unknown>();
  const declared = (written: unknown, weight = 1) => {
    entries += weight;
    if (entries > maxDeclaredEntries)
      throw new RangeError(
        `These fields' declaration has more than ${maxDeclaredEntries} entries.`,
      );
    if (typeof written !== "object" || written === null) return;
    for (const [name, value] of Object.entries(written))
      declared(value, Array.isArray(written) ? weight : name === "enum" ? choiceWeight : 1);
    if (!isNode(written) || typeof written.$ref !== "string") return;
    const target = schemaAt(document, written.$ref);
    if (following.has(target)) return;
    following.add(target);
    declared(target);
    following.delete(target);
  };

  let steps = 0;
  const overLimit = () =>
    new RangeError(`Checking these fields takes more than ${maxFieldSteps} steps.`);
  const spend = (schema: Node, size: number) => {
    steps += 1 + (size + items(schema.enum).length) / entriesPerStep;
    if (steps > maxFieldSteps) throw overLimit();
  };

  const given = (schema: unknown, value: unknown, followed = new Set<unknown>()) => {
    if (!isNode(schema)) return;
    spend(schema, sizeOf(value) + members(schema.properties).length);
    if (typeof schema.$ref === "string") {
      const target = schemaAt(document, schema.$ref);
      if (followed.has(target)) throw overLimit();
      followed.add(target);
      given(target, value, followed);
      followed.delete(target);
    }
    for (const key of samePlace)
      for (const choice of items(schema[key])) given(choice, value, followed);
    if (Array.isArray(value)) {
      const first = items(schema.prefixItems);
      for (const [index, item] of value.entries())
        given(index < first.length ? first[index] : schema.items, item);
    } else if (isNode(value))
      for (const [name, item] of Object.entries(value)) {
        given(schema.propertyNames, name);
        if (isNode(schema.properties) && Object.hasOwn(schema.properties, name))
          given(schema.properties[name], item);
        for (const pattern of members(schema.patternProperties)) given(pattern, item);
        given(schema.additionalProperties, item);
      }
  };

  declared(document);
  given(document, fields);
};

export const declaredFields = (document: JsonObject, fields: unknown) => {
  withinLimits(document, fields);
  const text = JSON.stringify(document);
  const limitsNames = nameRules.some((rule) => text.includes(`"${rule}"`));
  return Schema.toType(
    SchemaRepresentation.fromJsonSchemaDocument(JsonSchema.fromSchemaDraft2020_12(document), {
      patterns: limitsNames ? "error" : "ignore",
    }),
  );
};
