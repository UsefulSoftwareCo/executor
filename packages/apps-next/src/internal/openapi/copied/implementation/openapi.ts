/** Evaluate normalized metadata into ordinary tools, with account-specific security filtering. */
import { Effect, JsonPointer, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import {
  OpenapiError,
  OpenapiToolsOptions,
  isOpenapiReadMethod,
  type OpenapiTools,
  type OpenapiOperation,
  type OpenapiParameterDefaults,
} from "../contracts/openapi.ts";
import type { JsonObject, JsonValue } from "../contracts/schema.ts";
import { lazyJsonSchemaDecoder, once } from "./schema.ts";
import { createRequest } from "./openapi-request.ts";

/** Names of shared definitions a JSON value references directly as `#/$defs/<name>`. */
export function references(value: JsonValue, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const item of value) references(item, found);
  else if (value !== null && typeof value === "object")
    for (const [key, item] of Object.entries(value)) {
      if (key !== "$ref" || typeof item !== "string") references(item, found);
      else {
        const path = item.startsWith("#/$defs/") ? JsonPointer.parseUriFragment(item) : undefined;
        if (path?.[1] !== undefined) found.add(path[1]);
      }
    }
  return found;
}

/**
 * Make a schema self-contained with only the shared definitions it reaches. Cycles stay
 * references to the same definition. A missing definition stays unresolved and fails when
 * the schema compiles. The schema's own `$defs` keep precedence. `read` gives each definition as
 * these schemas read it, once, so they share one object for it.
 */
export const bundler = (
  definitions: Readonly<Record<string, JsonObject>>,
  read = (definition: JsonObject): JsonObject => definition,
) => {
  const views = new Map<string, JsonObject>();
  const direct = new Map<string, ReadonlySet<string>>();
  return (schema: JsonObject): JsonObject => {
    const reached = new Map<string, JsonObject>();
    const pending = [...references(schema)];
    for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
      const declared = Object.hasOwn(definitions, name) ? definitions[name] : undefined;
      if (declared === undefined || reached.has(name)) continue;
      let definition = views.get(name);
      if (definition === undefined) views.set(name, (definition = read(declared)));
      reached.set(name, definition);
      let names = direct.get(name);
      if (names === undefined) direct.set(name, (names = references(definition)));
      pending.push(...names);
    }
    if (reached.size === 0) return schema;
    const own = schema.$defs;
    return {
      ...schema,
      $defs: {
        ...Object.fromEntries(reached),
        ...(own !== null && typeof own === "object" && !Array.isArray(own) ? own : {}),
      },
    };
  };
};

const isObject = (value: unknown): value is JsonObject =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const schemaKeywords = new Set(["items", "additionalProperties", "then", "else"]);
const schemaLists = new Set(["allOf", "anyOf", "oneOf", "prefixItems"]);
const schemaMaps = new Set(["$defs", "properties", "patternProperties", "dependentSchemas"]);

/**
 * Schemas as a request reads them, at every keyword whose schemas its value must satisfy. A
 * description shares one schema between requests and responses, and OpenAPI applies the requirement
 * of a `readOnly` property to responses only, so a request's `required` leaves those names out. The mark may be on the property, or on a schema it references
 * or lists in `allOf`. An object's own declaration of a property replaces an inherited one, so an
 * entry that declares an id again without the mark still requires it. In an operation's `input` only
 * the body is the API's schema; its groups and their required parameters stay as they are.
 */
export const requestReading = (definitions: Readonly<Record<string, JsonObject>>) => {
  const memoizedByName = <A>(first: A, compute: (definition: JsonObject) => A) => {
    const known = new Map<string, A>();
    return (reference: JsonValue | undefined): A => {
      const path =
        typeof reference === "string" && reference.startsWith("#/$defs/")
          ? JsonPointer.parseUriFragment(reference)
          : undefined;
      const name = path?.length === 2 ? path[1] : undefined;
      const definition =
        name !== undefined && Object.hasOwn(definitions, name) ? definitions[name] : undefined;
      if (name === undefined || definition === undefined) return first;
      const found = known.get(name);
      if (found !== undefined) return found;
      known.set(name, first);
      const value = compute(definition);
      known.set(name, value);
      return value;
    };
  };
  const members = (node: JsonObject) => (Array.isArray(node.allOf) ? node.allOf : []);
  const isReadOnly = (node: JsonValue | undefined): boolean =>
    isObject(node) &&
    (node.readOnly === true || referencedReadOnly(node.$ref) || members(node).some(isReadOnly));
  const referencedReadOnly = memoizedByName(false, isReadOnly);
  const readOnlyNames = (node: JsonValue): ReadonlySet<string> => {
    if (!isObject(node)) return new Set();
    const names = new Set([
      ...referencedNames(node.$ref),
      ...members(node).flatMap((member) => [...readOnlyNames(member)]),
    ]);
    if (isObject(node.properties))
      for (const [name, property] of Object.entries(node.properties))
        if (isReadOnly(property)) names.add(name);
        else names.delete(name);
    return names;
  };
  const referencedNames = memoizedByName<ReadonlySet<string>>(new Set(), readOnlyNames);
  const readObject = (node: JsonObject): JsonObject =>
    Object.fromEntries(
      Object.entries(node).map(([key, value]) => {
        if (key === "required" && Array.isArray(value)) {
          const omitted = readOnlyNames(node);
          return [key, value.filter((name) => typeof name !== "string" || !omitted.has(name))];
        }
        if (schemaKeywords.has(key)) return [key, read(value)];
        if (schemaLists.has(key) && Array.isArray(value)) return [key, value.map(read)];
        if (schemaMaps.has(key) && isObject(value))
          return [
            key,
            Object.fromEntries(Object.entries(value).map(([name, item]) => [name, read(item)])),
          ];
        return [key, value];
      }),
    );
  const read = (node: JsonValue): JsonValue => (isObject(node) ? readObject(node) : node);
  return {
    definition: readObject,
    input: (input: JsonObject): JsonObject =>
      !Array.isArray(input.anyOf)
        ? input
        : {
            ...input,
            anyOf: input.anyOf.map((variant) =>
              isObject(variant) &&
              isObject(variant.properties) &&
              variant.properties.body !== undefined
                ? {
                    ...variant,
                    properties: { ...variant.properties, body: read(variant.properties.body) },
                  }
                : variant,
            ),
          },
  };
};

/** Make operation inputs self-contained, with each API schema as a request reads it. */
export const inputBundler = (definitions: Readonly<Record<string, JsonObject>>) => {
  const reading = requestReading(definitions);
  const bundle = bundler(definitions, reading.definition);
  return (input: JsonObject): JsonObject => bundle(reading.input(input));
};

const parameterGroups = { path: "path", query: "query", headers: "header" } as const;

/** Defaults for parameters this operation declares; other names never enter its input. */
const boundParameters = (op: OpenapiOperation, defaults: OpenapiParameterDefaults | undefined) =>
  (Object.keys(parameterGroups) as (keyof typeof parameterGroups)[]).flatMap((group) =>
    Object.entries(defaults?.[group] ?? {})
      .filter(([name]) =>
        op.request.parameters.some((p) => p.name === name && p.in === parameterGroups[group]),
      )
      .map(([name, value]) => ({ group, name, value })),
  );

/**
 * Make account-bound parameters optional. Validators omit the values so they stay account-free;
 * the published schema includes them as `default` so callers can see what an omission sends.
 */
export const parameterDefaultsInput = (
  op: OpenapiOperation,
  defaults: OpenapiParameterDefaults | undefined,
  publish: boolean,
): JsonObject => {
  const bound = boundParameters(op, defaults);
  if (!bound.length || !isObject(op.input.properties)) return op.input;
  const properties: Record<string, JsonValue> = { ...op.input.properties };
  let required = Array.isArray(op.input.required) ? op.input.required : [];
  for (const group of new Set(bound.map((entry) => entry.group))) {
    const shape = properties[group];
    if (!isObject(shape)) continue;
    const names = bound.filter((entry) => entry.group === group);
    const remaining = (Array.isArray(shape.required) ? shape.required : []).filter(
      (name) => !names.some((entry) => entry.name === name),
    );
    const fields = isObject(shape.properties) ? shape.properties : {};
    properties[group] = {
      ...shape,
      required: remaining,
      ...(publish
        ? {
            properties: {
              ...fields,
              ...Object.fromEntries(
                names.map(({ name, value }) => {
                  const field = isObject(fields[name]) ? fields[name] : {};
                  const note = "Optional; defaults to the value bound to the selected account.";
                  const description =
                    typeof field.description === "string" ? `${field.description} ${note}` : note;
                  return [name, { ...field, description, default: value }];
                }),
              ),
            },
          }
        : {}),
    };
    if (!remaining.length) required = required.filter((key) => key !== group);
  }
  return { ...op.input, properties, required };
};

/** Fill omitted account-bound parameters before validation. Explicit values are kept. */
const fillParameterDefaults = (
  op: OpenapiOperation,
  defaults: OpenapiParameterDefaults | undefined,
  value: unknown,
) => {
  const bound = boundParameters(op, defaults);
  if (!bound.length || !isObject(value)) return value;
  const result: Record<string, JsonValue> = { ...value };
  for (const { group, name, value: fallback } of bound) {
    const current = result[group] ?? {};
    if (!isObject(current)) return value;
    if (!Object.hasOwn(current, name)) result[group] = { ...current, [name]: fallback };
  }
  return result;
};

/** Account-free validators can be reused inside a Worker for one immutable revision. */
export const prepareOpenapiOperation = (
  op: OpenapiOperation,
  definitions: Readonly<Record<string, JsonObject>>,
  defaults?: OpenapiParameterDefaults,
) =>
  Effect.gen(function* () {
    const bundle = bundler(definitions);
    const bundleInput = inputBundler(definitions);
    const input = yield* lazyJsonSchemaDecoder(
      () => bundleInput(parameterDefaultsInput(op, defaults, false)),
      "overlapping",
    );
    const errors = yield* Effect.forEach(op.errorResponses ?? [], (response) =>
      lazyJsonSchemaDecoder(() => bundle(response.schema)).pipe(
        Effect.map((decoder) => ({ ...response, decoder })),
      ),
    );
    return {
      input,
      errors,
      output: once(() => (op.outputSchema === undefined ? undefined : bundle(op.outputSchema))),
    };
  });
export type PreparedOpenapiOperation = Effect.Success<ReturnType<typeof prepareOpenapiOperation>>;

/** Decode retained metadata and expose only operations supported by the selected account. */
export const openapiToolsEffect = (
  options: OpenapiToolsOptions,
  prepared?: ReadonlyMap<string, PreparedOpenapiOperation>,
): Effect.Effect<OpenapiTools, OpenapiError> =>
  Effect.gen(function* () {
    const config = yield* Schema.decodeUnknownEffect(OpenapiToolsOptions)(options).pipe(
      Effect.mapError(() => new OpenapiError({ reason: "invalid_definition" })),
    );
    const request = createRequest(config);
    const entries = yield* Effect.forEach(
      config.operations.filter((op) => request.available(op, config.account)),
      (op) =>
        Effect.gen(function* () {
          const schemas =
            prepared?.get(op.name) ??
            (yield* prepareOpenapiOperation(
              op,
              config.definitions ?? {},
              config.parameterDefaults,
            ));
          const { input, errors } = schemas;
          const tool: OpenapiTools[string] = {
            description: op.description,
            readOnly: isOpenapiReadMethod(op.method),
            input,
            run: (_context, value) =>
              Schema.decodeUnknownEffect(input)(
                fillParameterDefaults(op, config.parameterDefaults, value),
              ).pipe(
                Effect.mapError(
                  () =>
                    new OpenapiError({
                      reason: "invalid_input",
                      operation: { method: op.method, path: op.path },
                    }),
                ),
                Effect.flatMap((parsed) =>
                  request
                    .call(op, parsed, config.account, errors)
                    .pipe(
                      Effect.provideService(
                        FetchHttpClient.Fetch,
                        config.fetch ?? globalThis.fetch,
                      ),
                    ),
                ),
              ),
          };
          const output = op.outputSchema;
          if (output !== undefined)
            Object.defineProperty(tool, "outputSchema", {
              enumerable: true,
              get: schemas.output,
            });
          return [op.name, tool] as const;
        }),
    );
    return Object.fromEntries(entries);
  });
