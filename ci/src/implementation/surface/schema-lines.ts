import { Predicate } from "effect";
import type { Json, JsonObject } from "../../contracts/surface.ts";

const isObject = (value: Json | undefined): value is JsonObject =>
  Predicate.isObject(value) && !Array.isArray(value);
const asList = (value: Json | undefined): ReadonlyArray<Json> =>
  Array.isArray(value) ? value : [];

export const oneLine = (text: string) => text.replace(/\r?\n/gu, "\\n");

const constraintKeys = [
  "format",
  "pattern",
  "minLength",
  "maxLength",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minItems",
  "maxItems",
  "uniqueItems",
  "minProperties",
  "maxProperties",
  "contentMediaType",
  "contentEncoding",
] as const;

const constraints = (schema: JsonObject) => {
  const parts: Array<string> = [];
  for (const key of constraintKeys)
    if (schema[key] !== undefined) parts.push(`${key} ${JSON.stringify(schema[key])}`);
  if (schema.default !== undefined) parts.push(`default ${JSON.stringify(schema.default)}`);
  if (schema.deprecated === true) parts.push("deprecated");
  return parts.length === 0 ? "" : ` (${parts.join(", ")})`;
};

export const refName = (ref: string) => ref.replace(/^#\/(?:components\/schemas|\$defs)\//u, "");

const members = (schema: JsonObject) => asList(schema.anyOf ?? schema.oneOf).filter(isObject);

export const summary = (schema: Json | undefined): string => {
  if (schema === true || schema === undefined) return "unknown";
  if (schema === false) return "never";
  if (!isObject(schema)) return JSON.stringify(schema);
  if (Predicate.isString(schema.$ref)) return refName(schema.$ref);
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (Array.isArray(schema.enum)) return schema.enum.map((v) => JSON.stringify(v)).join(" | ");
  const union = members(schema);
  if (union.length > 0) return union.map(summary).join(" | ") + constraints(schema);
  const all = asList(schema.allOf).filter(isObject);
  if (all.length > 0) return all.map(summary).join(" & ") + constraints(schema);
  const type = schema.type;
  if (Array.isArray(type)) return type.map(String).join(" | ") + constraints(schema);
  if (type === "array") {
    const tuple = asList(schema.prefixItems);
    if (tuple.length > 0)
      return `[${tuple.map(summary).join(", ")}${schema.items === undefined || schema.items === false ? "" : `, ...${summary(schema.items)}`}]${constraints(schema)}`;
    return `Array<${summary(schema.items)}>${constraints(schema)}`;
  }
  if (type === "object" || isObject(schema.properties)) {
    const additional = schema.additionalProperties;
    if (!isObject(schema.properties) && isObject(additional))
      return `Record<${summary(schema.propertyNames ?? { type: "string" })}, ${summary(additional)}>${constraints(schema)}`;
    return `${additional === false ? "closed object" : "object"}${constraints(schema)}`;
  }
  if (Predicate.isString(type)) return type + constraints(schema);
  return Object.keys(schema).length === 0 ? "unknown" : `schema${constraints(schema)}`;
};

const nested = (schema: Json | undefined): schema is JsonObject =>
  isObject(schema) &&
  schema.$ref === undefined &&
  (isObject(schema.properties) ||
    members(schema).some(nested) ||
    asList(schema.allOf).some(nested) ||
    nested(schema.items) ||
    asList(schema.prefixItems).some(nested) ||
    nested(schema.additionalProperties));

export const schemaLines = (prefix: string, schema: Json | undefined): Array<string> => {
  const out: Array<string> = [`${prefix}: ${summary(schema)}`];
  if (!isObject(schema)) return out;
  if (Predicate.isString(schema.description) && schema.$ref === undefined)
    out.push(`${prefix} description: ${oneLine(schema.description)}`);
  const properties = schema.properties;
  if (isObject(properties)) {
    const required = new Set(asList(schema.required).map(String));
    for (const name of Object.keys(properties).sort())
      out.push(
        ...schemaLines(`${prefix}.${name}${required.has(name) ? "" : "?"}`, properties[name]),
      );
    if (nested(schema.additionalProperties))
      out.push(...schemaLines(`${prefix}.*`, schema.additionalProperties));
  } else if (nested(schema.additionalProperties)) {
    out.push(...schemaLines(`${prefix}.*`, schema.additionalProperties));
  }
  members(schema).forEach((member, index) => {
    if (nested(member)) out.push(...schemaLines(`${prefix}|${index + 1}`, member));
  });
  asList(schema.allOf).forEach((member, index) => {
    if (nested(member)) out.push(...schemaLines(`${prefix}&${index + 1}`, member));
  });
  asList(schema.prefixItems).forEach((member, index) => {
    if (nested(member)) out.push(...schemaLines(`${prefix}[${index}]`, member));
  });
  if (nested(schema.items)) out.push(...schemaLines(`${prefix}[]`, schema.items));
  return out;
};

export const sortLines = (lines: Iterable<string>) =>
  [...new Set(lines)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
