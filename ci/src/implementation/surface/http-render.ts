import { Predicate } from "effect";
import type { Json, JsonObject, ServedRoute, TypedOperation } from "../../contracts/surface.ts";
import { oneLine, refName, schemaLines, sortLines, summary } from "./schema-lines.ts";

const isObject = (value: Json | undefined): value is JsonObject =>
  Predicate.isObject(value) && !Array.isArray(value);
const canonical = (value: Json): string =>
  JSON.stringify(value, (_key, entry: Json) =>
    isObject(entry)
      ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : entry,
  );

const contentLines = (key: string, label: string, content: Json | undefined) => {
  const out: Array<string> = [];
  if (!isObject(content)) return out;
  for (const media of Object.keys(content).sort()) {
    const entry = content[media];
    out.push(
      ...schemaLines(`${key}  ${label} ${media}`, isObject(entry) ? entry.schema : undefined),
    );
  }
  return out;
};

const errorNames = (response: JsonObject) => {
  const names = new Set<string>();
  const visit = (schema: Json | undefined) => {
    if (!isObject(schema)) return;
    if (Predicate.isString(schema.$ref)) names.add(refName(schema.$ref).replace(/Encoded$/u, ""));
    else if (Array.isArray(schema.anyOf) || Array.isArray(schema.oneOf))
      for (const member of [
        ...(Array.isArray(schema.anyOf) ? schema.anyOf : []),
        ...(Array.isArray(schema.oneOf) ? schema.oneOf : []),
      ])
        visit(member);
    else names.add(summary(schema));
  };
  const content = response.content;
  if (isObject(content))
    for (const entry of Object.values(content)) visit(isObject(entry) ? entry.schema : undefined);
  if (names.size === 0 && Predicate.isString(response.description)) names.add(response.description);
  return [...names].sort();
};

export const typedLines = (key: string, typed: TypedOperation) => {
  const out: Array<string> = [`${key}  endpoint ${typed.group}.${typed.endpoint}`];
  for (const middleware of typed.middleware) out.push(`${key}  api middleware ${middleware}`);
  const { operation } = typed;
  if (Predicate.isString(operation.summary))
    out.push(`${key}  summary: ${oneLine(operation.summary)}`);
  if (Predicate.isString(operation.description))
    out.push(`${key}  description: ${oneLine(operation.description)}`);
  if (operation.deprecated === true) out.push(`${key}  deprecated`);
  if (Array.isArray(operation.security) && operation.security.length > 0)
    out.push(`${key}  security ${canonical(operation.security)}`);
  for (const parameter of Array.isArray(operation.parameters) ? operation.parameters : []) {
    if (!isObject(parameter)) continue;
    const place = parameter.in === "path" ? "path" : String(parameter.in);
    const name = `${String(parameter.name)}${parameter.required === true ? "" : "?"}`;
    out.push(...schemaLines(`${key}  ${place} ${name}`, parameter.schema));
  }
  const body = operation.requestBody;
  if (isObject(body)) {
    out.push(...contentLines(key, body.required === true ? "body" : "body?", body.content));
  }
  const responses = isObject(operation.responses) ? operation.responses : {};
  for (const status of Object.keys(responses).sort()) {
    const response = responses[status];
    if (!isObject(response)) continue;
    if (/^[45]/u.test(status))
      out.push(`${key}  error ${status}: ${errorNames(response).join(" | ")}`);
    else {
      out.push(`${key}  ${status} ${oneLine(String(response.description ?? ""))}`);
      out.push(...contentLines(key, status, response.content));
      if (isObject(response.headers))
        for (const header of Object.keys(response.headers).sort()) {
          const entry = response.headers[header];
          out.push(
            ...schemaLines(
              `${key}  ${status} header ${header}`,
              isObject(entry) ? entry.schema : undefined,
            ),
          );
        }
    }
  }
  return out;
};

export const routeKey = (route: Pick<ServedRoute, "method" | "path">) =>
  `${route.method} ${route.path}`;

export const mergeSchemas = (operations: ReadonlyArray<TypedOperation>) => {
  const merged = new Map<string, Json>();
  for (const operation of operations)
    for (const [name, schema] of Object.entries(operation.schemas)) {
      const existing = merged.get(name);
      if (existing !== undefined && canonical(existing) !== canonical(schema))
        throw new Error(
          `Two served endpoints define the schema ${name} differently; give one of them another identifier`,
        );
      merged.set(name, schema);
    }
  return merged;
};

export const schemaFileLines = (schemas: ReadonlyMap<string, Json>) =>
  sortLines([...schemas].flatMap(([name, schema]) => schemaLines(name, schema)));
