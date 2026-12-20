import { JsonPointer, Predicate } from "effect";

type Schema = Readonly<Record<string, unknown>>;

export type Group = "path" | "query" | "headers" | "body";

const groups: ReadonlyArray<Group> = ["path", "query", "headers", "body"];

const isSchema = (value: unknown): value is Schema =>
  Predicate.isObject(value) && !Array.isArray(value);

type Definitions = Readonly<Record<string, unknown>>;

/** A `#/$defs/` name's schema: in the input's own `$defs`, then in the given definitions. */
type Lookup = (name: string) => unknown;

const namedIn = (definitions: Definitions) => (name: string) =>
  Object.hasOwn(definitions, name) ? definitions[name] : undefined;

const lookupOf = (root: Schema, definitions: Definitions = {}): Lookup => {
  const inRoot = namedIn(isSchema(root["$defs"]) ? root["$defs"] : {});
  const given = namedIn(definitions);
  return (name) => inRoot(name) ?? given(name);
};

const resolved = (lookup: Lookup, schema: Schema): Schema => {
  const ref = schema["$ref"];
  if (typeof ref !== "string" || !ref.startsWith("#/$defs/")) return schema;
  const name = JsonPointer.parseUriFragment(ref)?.[1];
  const found = name === undefined ? undefined : lookup(name);
  return isSchema(found) ? found : schema;
};

const propertiesOf = (schema: Schema): Schema =>
  isSchema(schema["properties"]) ? schema["properties"] : {};

const branches = (schema: Schema): ReadonlyArray<Schema> =>
  ["anyOf", "oneOf", "allOf"].flatMap((keyword) => {
    const listed = schema[keyword];
    return Array.isArray(listed) ? listed.filter(isSchema) : [];
  });

const shapesOf = (lookup: Lookup, schema: Schema, group: Group): ReadonlyArray<Schema> => {
  const shape = propertiesOf(schema)[group];
  return [
    ...(isSchema(shape) ? [resolved(lookup, shape)] : []),
    ...branches(schema).flatMap((branch) => shapesOf(lookup, branch, group)),
  ];
};

/** The names each group of an operation's input declares, which a provided value may fill. */
export type Fields = Readonly<Partial<Record<Group, ReadonlyArray<string>>>>;

/**
 * The property names of each group of `input`: path, query, headers, and top-level body
 * properties (in any media type's body). A `#/$defs/` reference resolves in `input`'s own
 * `$defs`, then in `definitions`, so an operation's input needs no bundling first.
 */
export const fieldsOf = (input: Schema, definitions?: Definitions): Fields => {
  const lookup = lookupOf(input, definitions);
  const fields: Partial<Record<Group, ReadonlyArray<string>>> = {};
  for (const group of groups) {
    const names = [
      ...new Set(
        shapesOf(lookup, input, group).flatMap((shape) => Object.keys(propertiesOf(shape))),
      ),
    ];
    if (names.length > 0) fields[group] = names;
  }
  return fields;
};

/** {@link placements} from an input's {@link Fields}. */
export const placedIn = (fields: Fields, keys: ReadonlyArray<string>) => {
  const placed: Record<string, Group> = {};
  for (const key of keys)
    for (const group of groups)
      if (fields[group]?.includes(key) === true) {
        placed[key] = group;
        break;
      }
  return placed;
};

/**
 * Where each provided name goes in an operation's input: the first group, in the order path,
 * query, headers, top-level body property (in any media type's body), whose schema declares a
 * property of that name.
 */
export const placements = (input: Schema, keys: ReadonlyArray<string>) =>
  placedIn(fieldsOf(input), keys);

const stripped = (
  root: Schema,
  schema: Schema,
  group: Group,
  names: ReadonlyArray<string>,
): Schema => {
  const properties = propertiesOf(schema);
  const own = properties[group];
  const listed = branches(schema);
  const out: Record<string, unknown> = { ...schema };
  if (isSchema(own)) {
    const shape = resolved(lookupOf(root), own);
    out["properties"] = {
      ...properties,
      [group]: {
        ...shape,
        properties: Object.fromEntries(
          Object.entries(propertiesOf(shape)).filter(([name]) => !names.includes(name)),
        ),
        required: (Array.isArray(shape["required"])
          ? (shape["required"] as Array<string>)
          : []
        ).filter((name) => !names.includes(name)),
      },
    };
  }
  for (const keyword of ["anyOf", "oneOf", "allOf"])
    if (Array.isArray(schema[keyword]))
      out[keyword] = (schema[keyword] as Array<unknown>).map((branch) =>
        isSchema(branch) ? stripped(root, branch, group, names) : branch,
      );
  return listed.length === 0 && !isSchema(own) ? schema : out;
};

/** The input schema with each placed name removed from its group, and the group's `required`. */
export const withoutPlaced = (input: Schema, placed: Readonly<Record<string, Group>>): Schema => {
  let schema = input;
  for (const group of groups) {
    const names = Object.entries(placed)
      .filter(([, at]) => at === group)
      .map(([name]) => name);
    if (names.length === 0) continue;
    schema = stripped(input, schema, group, names);
    const shape = propertiesOf(schema)[group];
    if (
      isSchema(shape) &&
      (Array.isArray(shape["required"]) ? shape["required"].length : 0) === 0 &&
      Array.isArray(schema["required"])
    )
      schema = {
        ...schema,
        required: (schema["required"] as Array<string>).filter((name) => name !== group),
      };
  }
  return schema;
};

/** The call's arguments with each placed name removed from its group, as an approval sees them. */
export const withoutPlacedValues = (
  args: Readonly<Record<string, unknown>>,
  placed: Readonly<Record<string, Group>>,
) => {
  const kept: Record<string, unknown> = { ...args };
  for (const [name, group] of Object.entries(placed)) {
    const current = kept[group];
    if (!isSchema(current) || !Object.hasOwn(current, name)) continue;
    kept[group] = Object.fromEntries(Object.entries(current).filter(([key]) => key !== name));
  }
  return kept;
};

/** The call's arguments with each placed value set in its group, over what the model sent. */
export const withPlaced = (
  args: Readonly<Record<string, unknown>>,
  values: ReadonlyArray<readonly [string, Group, unknown]>,
) => {
  const sent: Record<string, unknown> = { ...args };
  for (const [name, group, value] of values) {
    const current = sent[group];
    sent[group] = { ...(isSchema(current) ? current : {}), [name]: value };
  }
  return sent;
};
