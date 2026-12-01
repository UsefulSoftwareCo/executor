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

const fieldInput = (field: Field, types: ReadonlyMap<string, NamedType>) => {
  const definitions = new Map<string, Record<string, unknown>>();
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
      if (!definitions.has(type.name)) {
        definitions.set(type.name, {});
        definitions.set(type.name, argsSchema(type.inputFields));
      }
      return { $ref: `#/$defs/${type.name}` };
    }
    if (type.kind !== "SCALAR") throw invalid(`the input type ${type.name} is a ${type.kind}`);
    return scalarSchema(type.name);
  };
  const argsSchema = (args: Field["args"]): Record<string, unknown> => ({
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
  });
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
  const schema = {
    type: "object",
    additionalProperties: false,
    properties: {
      arguments: argsSchema(field.args),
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
    ...(definitions.size === 0 ? {} : { $defs: Object.fromEntries(definitions) }),
  };
  return { composite, selection: leaves.length > 0 ? leaves.join(" ") : "__typename", schema };
};

/** One definition per root query and mutation field, `query_<field>` and `mutation_<field>`. */
export const definitions = (introspection: Introspection): ReadonlyArray<Definition> => {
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
  let schemaBytes = 0;
  return roots.map(({ kind, field }) => {
    const input = fieldInput(field, types);
    schemaBytes += JSON.stringify(input.schema).length;
    if (schemaBytes > maxSchemaBytes)
      throw invalid(`its tools' input schemas pass ${maxSchemaBytes} bytes`);
    return {
      name: `${kind}_${field.name}`,
      kind,
      field: field.name,
      description:
        typeof field.description === "string" && field.description.length > 0
          ? field.description
          : field.name,
      arguments: field.args.map((arg) => ({ name: arg.name, type: typeName(arg.type) })),
      inputSchema: input.schema,
      composite: input.composite,
      selection: input.selection,
    };
  });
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
