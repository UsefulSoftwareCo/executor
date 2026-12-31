import type { EventArguments } from "../contracts/events.ts";
import { schemaAt } from "./schema-reference.ts";

type Verdict = boolean | "open";
type Names = ReadonlyArray<string>;
type Declared = Filter | boolean;
type Value = EventArguments[string] | EventArguments;

interface Filter {
  readonly type?: string | Names;
  readonly const?: unknown;
  readonly enum?: ReadonlyArray<unknown>;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly pattern?: string;
  readonly format?: string;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly exclusiveMinimum?: number;
  readonly exclusiveMaximum?: number;
  readonly multipleOf?: number;
  readonly required?: Names;
  readonly minProperties?: number;
  readonly maxProperties?: number;
  readonly properties?: Readonly<Record<string, Declared>>;
  readonly patternProperties?: Readonly<Record<string, Declared>>;
  readonly additionalProperties?: Declared;
  readonly unevaluatedProperties?: Declared;
  readonly propertyNames?: Declared;
  readonly dependentRequired?: Readonly<Record<string, Names>>;
  readonly dependentSchemas?: Readonly<Record<string, Declared>>;
  readonly dependencies?: Readonly<Record<string, Names | Declared>>;
  readonly $ref?: string;
  readonly $recursiveRef?: string;
  readonly allOf?: ReadonlyArray<Declared>;
  readonly anyOf?: ReadonlyArray<Declared>;
  readonly oneOf?: ReadonlyArray<Declared>;
  readonly not?: Declared;
  readonly if?: Declared;
  readonly then?: Declared;
  readonly else?: Declared;
}

export const maxFilterSteps = 2_000;
const charactersPerStep = 1_000;
const entriesPerStep = 100;
const tolerance = 1.192_092_9e-7;

class StepsSpent extends Error {}

const negated = (verdict: Verdict): Verdict => (verdict === "open" ? "open" : !verdict);

const all = (verdicts: Iterable<Verdict>): Verdict => {
  let open = false;
  for (const verdict of verdicts) {
    if (verdict === false) return false;
    open ||= verdict === "open";
  }
  return open ? "open" : true;
};

const any = (verdicts: Iterable<Verdict>): Verdict => {
  let open = false;
  for (const verdict of verdicts) {
    if (verdict === true) return true;
    open ||= verdict === "open";
  }
  return open ? "open" : false;
};

const exactlyOne = (verdicts: Iterable<Verdict>): Verdict => {
  let matches = 0;
  let open = false;
  for (const verdict of verdicts) {
    if (verdict === true && ++matches > 1) return false;
    open ||= verdict === "open";
  }
  return open ? "open" : matches === 1;
};

const isArguments = (value: Value): value is EventArguments => typeof value === "object";

const hasType = (value: Value, type: string) =>
  typeof value === type || (type === "integer" && Number.isInteger(value));

const weight = (value: Value) =>
  1 + (typeof value === "string" ? value.length / charactersPerStep : 0);

const isMultiple = (value: number, factor: number) => {
  const remainder = value % factor;
  return Math.abs(remainder) < tolerance || Math.abs(factor - remainder) < tolerance;
};

const isNames = (needed: Names | Declared): needed is Names => Array.isArray(needed);

const isDeclared = (value: unknown): value is Declared =>
  typeof value === "boolean" ||
  (typeof value === "object" && value !== null && !Array.isArray(value));

const evaluator = (root: Filter) => {
  let steps = 0;
  const spend = (count: number) => {
    steps += count;
    if (steps > maxFilterSteps) throw new StepsSpent();
  };

  const listed = <A>(entries: ReadonlyArray<A>, each = 1) => {
    spend((entries.length * each) / entriesPerStep);
    return entries;
  };

  const referenced = (reference: string): Declared | undefined => {
    spend(reference.length / entriesPerStep);
    const target = schemaAt(root, reference);
    return isDeclared(target) ? target : undefined;
  };

  const each = function* (schemas: ReadonlyArray<Declared>, value: Value) {
    for (const schema of schemas) yield accepts(schema, value);
  };

  const text = function* (schema: Filter, value: string): Generator<Verdict> {
    if (schema.minLength !== undefined || schema.maxLength !== undefined) {
      const length = Array.from(value).length;
      yield length >= (schema.minLength ?? 0) && length <= (schema.maxLength ?? Infinity);
    }
    if (schema.pattern !== undefined || schema.format !== undefined) yield "open";
  };

  const number = function* (schema: Filter, value: number): Generator<Verdict> {
    if (schema.minimum !== undefined) yield value >= schema.minimum;
    if (schema.maximum !== undefined) yield value <= schema.maximum;
    if (typeof schema.exclusiveMinimum === "number") yield value > schema.exclusiveMinimum;
    if (typeof schema.exclusiveMaximum === "number") yield value < schema.exclusiveMaximum;
    if (schema.multipleOf !== undefined) yield isMultiple(value, schema.multipleOf);
  };

  const fields = function* (schema: Filter, value: EventArguments): Generator<Verdict> {
    const names = listed(Object.keys(value));
    const has = (name: string) => Object.hasOwn(value, name);
    if (schema.required !== undefined) yield listed(schema.required).every(has);
    if (schema.minProperties !== undefined) yield names.length >= schema.minProperties;
    if (schema.maxProperties !== undefined) yield names.length <= schema.maxProperties;
    if (schema.unevaluatedProperties !== undefined) yield "open";
    for (const [name, needed] of listed(Object.entries(schema.dependentRequired ?? {})))
      if (has(name)) yield listed(needed).every(has);
    for (const [name, needed] of listed(Object.entries(schema.dependentSchemas ?? {})))
      if (has(name)) yield accepts(needed, value);
    for (const [name, needed] of listed(Object.entries(schema.dependencies ?? {})))
      if (has(name)) yield isNames(needed) ? listed(needed).every(has) : accepts(needed, value);
    for (const [name, field] of Object.entries(value)) {
      if (schema.propertyNames !== undefined) yield accepts(schema.propertyNames, name);
      if (schema.properties !== undefined && Object.hasOwn(schema.properties, name))
        yield accepts(schema.properties[name]!, field);
      else if (schema.patternProperties !== undefined) yield "open";
      else if (schema.additionalProperties !== undefined)
        yield accepts(schema.additionalProperties, field);
    }
  };

  const keywords = function* (schema: Filter, value: Value): Generator<Verdict> {
    if (schema.type !== undefined)
      yield listed([schema.type].flat()).some((type) => hasType(value, type));
    if (isArguments(value)) {
      if (schema.const !== undefined || schema.enum !== undefined) yield "open";
    } else {
      if (schema.const !== undefined) yield value === schema.const;
      if (schema.enum !== undefined) yield listed(schema.enum, weight(value)).includes(value);
    }
    if (typeof value === "string") yield* text(schema, value);
    else if (typeof value === "number") yield* number(schema, value);
    else if (isArguments(value)) yield* fields(schema, value);
    if (schema.$ref !== undefined) {
      const target = referenced(schema.$ref);
      yield target === undefined ? "open" : accepts(target, value);
    }
    if (schema.$recursiveRef !== undefined) yield "open";
    if (schema.allOf !== undefined) yield all(each(schema.allOf, value));
    if (schema.anyOf !== undefined) yield any(each(schema.anyOf, value));
    if (schema.oneOf !== undefined) yield exactlyOne(each(schema.oneOf, value));
    if (schema.not !== undefined) yield negated(accepts(schema.not, value));
    if (schema.if !== undefined) {
      const condition = accepts(schema.if, value);
      const when = (branch: Declared | undefined) =>
        branch === undefined ? true : accepts(branch, value);
      if (condition === "open") {
        const met = when(schema.then);
        yield met === when(schema.else) ? met : "open";
      } else yield when(condition ? schema.then : schema.else);
    }
  };

  const accepts = (schema: Declared, value: Value): Verdict => {
    spend(weight(value));
    return typeof schema === "boolean" ? schema : all(keywords(schema, value));
  };
  return accepts;
};

export type FilterVerdict = "fits" | "refused" | "over-limit" | "invalid-filters";

export const checkFilters = (
  filters: Readonly<Record<string, unknown>>,
  args: EventArguments,
): FilterVerdict => {
  const { required: _required, ...declared } = filters;
  const schema: Filter = { ...declared, additionalProperties: false };
  try {
    return evaluator(schema)(schema, args) === false ? "refused" : "fits";
  } catch (error) {
    return error instanceof StepsSpent || error instanceof RangeError
      ? "over-limit"
      : "invalid-filters";
  }
};
