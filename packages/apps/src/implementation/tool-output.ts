import { Effect, Schema } from "effect";

/**
 * Match JSON's handling of undefined before either output check, including inside json() fields.
 * Array.from visits holes too. Leave other values to the declared schema and JSON codec.
 */
const withoutUndefined = (value: unknown): unknown => {
  if (Array.isArray(value))
    return Array.from(value, (item) => (item === undefined ? null : withoutUndefined(item)));
  if (typeof value !== "object" || value === null) return value;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .map(([key, item]) => [key, withoutUndefined(item)]),
  );
};

export const decodeToolOutput = (schema: Schema.Decoder<unknown> | undefined, output: unknown) =>
  Effect.suspend(() => {
    const result = withoutUndefined(output);
    return schema === undefined
      ? Effect.succeed(result)
      : Schema.decodeUnknownEffect(schema)(result);
  });
