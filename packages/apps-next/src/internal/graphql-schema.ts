import { Schema } from "effect";
import {
  Kind,
  OperationTypeNode,
  parse,
  parseType,
  print,
  type DocumentNode,
  type SelectionSetNode,
} from "graphql";

const Name = Schema.String.check(Schema.isPattern(/^[_A-Za-z][_0-9A-Za-z]*$/u));

const TypeKind = Schema.Literals([
  "SCALAR",
  "OBJECT",
  "INTERFACE",
  "UNION",
  "ENUM",
  "INPUT_OBJECT",
  "LIST",
  "NON_NULL",
]);

export interface TypeRef {
  readonly kind: typeof TypeKind.Type;
  readonly name: string | null;
  readonly ofType?: TypeRef | null | undefined;
}

const TypeRef: Schema.Codec<TypeRef> = Schema.Struct({
  kind: TypeKind,
  name: Schema.NullOr(Name),
  ofType: Schema.optional(Schema.NullOr(Schema.suspend(() => TypeRef))),
});

const Argument = Schema.Struct({
  name: Name,
  description: Schema.optional(Schema.NullOr(Schema.String)),
  type: TypeRef,
  defaultValue: Schema.optional(Schema.NullOr(Schema.String)),
});

const Field = Schema.Struct({
  name: Name,
  description: Schema.optional(Schema.NullOr(Schema.String)),
  args: Schema.Array(Argument),
  type: TypeRef,
});
type Field = typeof Field.Type;

export const Introspection = Schema.Struct({
  __schema: Schema.Struct({
    queryType: Schema.NullOr(Schema.Struct({ name: Name })),
    mutationType: Schema.optional(Schema.NullOr(Schema.Struct({ name: Name }))),
    types: Schema.Array(
      Schema.Struct({
        kind: TypeKind,
        name: Name,
        fields: Schema.optional(Schema.NullOr(Schema.Array(Field))),
        inputFields: Schema.optional(Schema.NullOr(Schema.Array(Argument))),
        enumValues: Schema.optional(Schema.NullOr(Schema.Array(Schema.Struct({ name: Name })))),
      }),
    ),
  }),
});
export type Introspection = typeof Introspection.Type;
type NamedType = Introspection["__schema"]["types"][number];

/** What a call needs of one root field, kept in the store: no credential, no executable schema. */
export const Definition = Schema.Struct({
  name: Schema.String,
  kind: Schema.Literals(["query", "mutation"]),
  field: Name,
  description: Schema.String,
  arguments: Schema.Array(Schema.Struct({ name: Name, type: Schema.String })),
  inputSchema: Schema.Record(Schema.String, Schema.Unknown),
  composite: Schema.Boolean,
  selection: Schema.String,
});
export type Definition = typeof Definition.Type;

export class InvalidSchema extends Schema.TaggedError<InvalidSchema>()("InvalidSchema", {
  message: Schema.String,
}) {}

export class InvalidSelection extends Schema.TaggedError<InvalidSelection>()("InvalidSelection", {
  message: Schema.String,
}) {}

const invalid = (message: string) => new InvalidSchema({ message });

const maxRootFields = 10_000;
const maxSchemaBytes = 8 * 1024 * 1024;

/**
 * The most one tool's input schema may take whole. A field past it, or past what is left of
 * {@link maxSchemaBytes}, is listed with its input types named instead of described.
 */
export const maxToolSchemaBytes = 512 * 1024;

const wrapped = (type: TypeRef): TypeRef => {
  if (type.ofType === undefined || type.ofType === null)
    throw invalid(`a ${type.kind} type has no inner type`);
  return type.ofType;
};

const named = (type: TypeRef): TypeRef =>
  type.kind === "LIST" || type.kind === "NON_NULL" ? named(wrapped(type)) : type;

const typeName = (type: TypeRef): string => {
  if (type.kind === "NON_NULL") return `${typeName(wrapped(type))}!`;
  if (type.kind === "LIST") return `[${typeName(wrapped(type))}]`;
  if (type.name === null) throw invalid(`a ${type.kind} type has no name`);
  return type.name;
};

const scalarSchema = (name: string): Record<string, unknown> => {
  switch (name) {
    case "Int":
      return { type: "integer", minimum: -2147483648, maximum: 2147483647 };
    case "Float":
      return { type: "number" };
    case "Boolean":
      return { type: "boolean" };
    case "ID":
      return { anyOf: [{ type: "string" }, { type: "integer" }] };
    case "String":
      return { type: "string" };
    default:
      return {};
  }
};

const isRequired = (arg: {
  readonly type: TypeRef;
  readonly defaultValue?: string | null | undefined;
}) => arg.type.kind === "NON_NULL" && (arg.defaultValue === undefined || arg.defaultValue === null);

type Args = Field["args"];

/** An input object's own schema, its inputs by `$ref`, and the input objects it names. */
interface InputType {
  readonly schema: Record<string, unknown>;
  readonly bytes: number;
  readonly refers: ReadonlySet<string>;
}

/**
 * Input schemas for the fields of one schema: each input object is converted once, and a field's
 * schema puts the input objects it reaches under `$defs`. `abridged` names them instead: an
 * input object argument is `{ type: "object" }` described by its GraphQL type.
 */
const inputSchemas = (types: ReadonlyMap<string, NamedType>) => {
  const inputTypes = new Map<string, InputType>();
  const argsSchema = (args: Args, refers: Set<string> | undefined): Record<string, unknown> => {
    const convert = (ref: TypeRef): Record<string, unknown> =>
      ref.kind === "NON_NULL" ? nonNull(wrapped(ref)) : { anyOf: [nonNull(ref), { type: "null" }] };
    const nonNull = (ref: TypeRef): Record<string, unknown> => {
      if (ref.kind === "LIST") return { type: "array", items: convert(wrapped(ref)) };
      if (ref.name === null) throw invalid(`a ${ref.kind} type has no name`);
      const type = types.get(ref.name);
      if (type === undefined) throw invalid(`the type ${ref.name} is not in the schema`);
      if (type.kind === "ENUM" && type.enumValues)
        return { type: "string", enum: type.enumValues.map((item) => item.name) };
      if (type.kind === "INPUT_OBJECT" && type.inputFields) {
        if (refers === undefined)
          return {
            type: "object",
            description: `A GraphQL ${type.name}, not described here: the full input schema of this field is too large to list`,
          };
        refers.add(type.name);
        return { $ref: `#/$defs/${type.name}` };
      }
      if (type.kind !== "SCALAR") throw invalid(`the input type ${type.name} is a ${type.kind}`);
      return scalarSchema(type.name);
    };
    return {
      type: "object",
      additionalProperties: false,
      properties: Object.fromEntries(
        args.map((arg) => [
          arg.name,
          {
            ...convert(arg.type),
            ...(typeof arg.description === "string" && arg.description.length > 0
              ? { description: arg.description }
              : {}),
          },
        ]),
      ),
      required: args.filter(isRequired).map((arg) => arg.name),
    };
  };
  const inputType = (name: string): InputType => {
    const known = inputTypes.get(name);
    if (known !== undefined) return known;
    const refers = new Set<string>();
    const schema = argsSchema(types.get(name)?.inputFields ?? [], refers);
    const made = { schema, bytes: JSON.stringify(schema).length, refers };
    inputTypes.set(name, made);
    return made;
  };
  /** Every input object `args` reach, in the order first reached. */
  const reached = (direct: ReadonlySet<string>) => {
    const seen = new Set<string>();
    const queue = [...direct];
    for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
      if (seen.has(name)) continue;
      seen.add(name);
      for (const next of inputType(name).refers) if (!seen.has(next)) queue.push(next);
    }
    return [...seen];
  };
  return {
    full: (args: Args) => {
      const refers = new Set<string>();
      const schema = argsSchema(args, refers);
      const defs = reached(refers);
      return {
        schema,
        defs,
        bytes:
          JSON.stringify(schema).length +
          defs.reduce((sum, name) => sum + inputType(name).bytes + name.length + 4, 0),
      };
    },
    abridged: (args: Args) => {
      const schema = argsSchema(args, undefined);
      return { schema, defs: [] as ReadonlyArray<string>, bytes: JSON.stringify(schema).length };
    },
    defsOf: (names: ReadonlyArray<string>) =>
      Object.fromEntries(names.map((name) => [name, inputType(name).schema])),
  };
};

const fieldShape = (field: Field, types: ReadonlyMap<string, NamedType>) => {
  const output = named(field.type);
  const composite =
    output.kind === "OBJECT" || output.kind === "INTERFACE" || output.kind === "UNION";
  const leaves =
    types
      .get(output.name ?? "")
      ?.fields?.filter((child) => {
        const type = named(child.type);
        return (type.kind === "SCALAR" || type.kind === "ENUM") && !child.args.some(isRequired);
      })
      .map((child) => child.name) ?? [];
  return { composite, selection: leaves.length > 0 ? leaves.join(" ") : "__typename" };
};

const toolSchema = (
  field: Field,
  composite: boolean,
  args: Record<string, unknown>,
  defs: Readonly<Record<string, unknown>>,
) => ({
  type: "object",
  additionalProperties: false,
  properties: {
    arguments: args,
    ...(composite
      ? {
          select: {
            type: "string",
            minLength: 1,
            description:
              "Fields to return, e.g. id name items { id title }. Omit to select scalar fields.",
          },
        }
      : {}),
  },
  required: field.args.some(isRequired) ? ["arguments"] : [],
  ...(Object.keys(defs).length === 0 ? {} : { $defs: defs }),
});

/** The definitions of a schema's root fields, and the fields whose input types are only named. */
export interface Compiled {
  readonly definitions: ReadonlyArray<Definition>;
  readonly abridged: ReadonlyArray<string>;
}

/**
 * One definition per root query and mutation field, `query_<field>` and `mutation_<field>`.
 *
 * **Details**
 *
 * - Each tool's input schema holds the input objects its arguments reach under `$defs`, so a
 *   recursive input type is described once.
 * - The input schemas together stay within 8 MiB and each within {@link maxToolSchemaBytes}: a
 *   field past its own bound, and then the largest fields until the rest fit, are abridged, their
 *   input object arguments named by GraphQL type instead of described. Every field stays listed
 *   and callable; `abridged` names those fields. Only a schema whose fields do not fit even
 *   abridged is refused.
 */
export const definitions = (introspection: Introspection): Compiled => {
  const types = new Map(introspection.__schema.types.map((type) => [type.name, type]));
  const roots = [
    { kind: "query" as const, type: introspection.__schema.queryType },
    { kind: "mutation" as const, type: introspection.__schema.mutationType ?? null },
  ].flatMap(({ kind, type }) =>
    (type === null ? [] : (types.get(type.name)?.fields ?? [])).map((field) => ({ kind, field })),
  );
  if (roots.length > maxRootFields)
    throw invalid(
      `it has ${roots.length} root fields, more than the ${maxRootFields} one listing holds`,
    );
  const schemas = inputSchemas(types);
  const inputs = roots.map(({ field }) => {
    const full = schemas.full(field.args);
    return full.bytes <= maxToolSchemaBytes || full.defs.length === 0
      ? { ...full, abridged: false }
      : { ...schemas.abridged(field.args), abridged: true };
  });
  let total = inputs.reduce((sum, input) => sum + input.bytes, 0);
  if (total > maxSchemaBytes) {
    const largest = inputs
      .map((input, index) => ({ index, bytes: input.bytes, named: input.defs.length > 0 }))
      .filter((entry) => entry.named)
      .sort((a, b) => b.bytes - a.bytes);
    for (const { index } of largest) {
      if (total <= maxSchemaBytes) break;
      const field = roots[index]?.field;
      const before = inputs[index];
      if (field === undefined || before === undefined) continue;
      const after = schemas.abridged(field.args);
      inputs[index] = { ...after, abridged: true };
      total += after.bytes - before.bytes;
    }
  }
  if (total > maxSchemaBytes)
    throw invalid(`its tools' input schemas pass ${maxSchemaBytes} bytes even abridged`);
  const abridged: Array<string> = [];
  const compiled = roots.map(({ kind, field }, index): Definition => {
    const input = inputs[index] ?? { ...schemas.abridged(field.args), abridged: true };
    const shape = fieldShape(field, types);
    const name = `${kind}_${field.name}`;
    if (input.abridged) abridged.push(name);
    return {
      name,
      kind,
      field: field.name,
      description:
        typeof field.description === "string" && field.description.length > 0
          ? field.description
          : field.name,
      arguments: field.args.map((arg) => ({ name: arg.name, type: typeName(arg.type) })),
      inputSchema: toolSchema(field, shape.composite, input.schema, schemas.defsOf(input.defs)),
      composite: shape.composite,
      selection: shape.selection,
    };
  });
  return { definitions: compiled, abridged };
};

const selectionOf = (text: string): SelectionSetNode => {
  const document: DocumentNode = parse(`query { result { ${text} } }`);
  const definition = document.definitions[0];
  if (
    document.definitions.length !== 1 ||
    definition?.kind !== Kind.OPERATION_DEFINITION ||
    definition.selectionSet.selections.length !== 1
  )
    throw new InvalidSelection({ message: "select must be one list of fields" });
  const field = definition.selectionSet.selections[0];
  if (
    field?.kind !== Kind.FIELD ||
    field.name.value !== "result" ||
    field.selectionSet === undefined
  )
    throw new InvalidSelection({ message: "select must be one list of fields" });
  return field.selectionSet;
};

/** The operation text for one call: only the arguments given become variables. */
export const operation = (
  definition: Definition,
  variables: Readonly<Record<string, unknown>>,
  select: string | undefined,
): string => {
  const used = definition.arguments.filter((arg) => Object.hasOwn(variables, arg.name));
  return print({
    kind: Kind.DOCUMENT,
    definitions: [
      {
        kind: Kind.OPERATION_DEFINITION,
        operation:
          definition.kind === "query" ? OperationTypeNode.QUERY : OperationTypeNode.MUTATION,
        variableDefinitions: used.map((arg) => ({
          kind: Kind.VARIABLE_DEFINITION,
          variable: { kind: Kind.VARIABLE, name: { kind: Kind.NAME, value: arg.name } },
          type: parseType(arg.type),
        })),
        selectionSet: {
          kind: Kind.SELECTION_SET,
          selections: [
            {
              kind: Kind.FIELD,
              name: { kind: Kind.NAME, value: definition.field },
              arguments: used.map((arg) => ({
                kind: Kind.ARGUMENT,
                name: { kind: Kind.NAME, value: arg.name },
                value: { kind: Kind.VARIABLE, name: { kind: Kind.NAME, value: arg.name } },
              })),
              ...(definition.composite
                ? { selectionSet: selectionOf(select ?? definition.selection) }
                : {}),
            },
          ],
        },
      },
    ],
  });
};
