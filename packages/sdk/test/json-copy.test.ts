import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { copyJson } from "../src/implementation/json-copy.ts";
import declarations from "./json-copy.verifies.ts";

const nested = (depth: number) => {
  let value: unknown = "end";
  for (let level = 0; level < depth; level++) value = { value };
  return value;
};
const sparse: Array<number> = [];
sparse[2] = 1;
const unusual = {
  undefined: undefined,
  negativeZero: -0,
  notANumber: Number.NaN,
  infinite: Number.POSITIVE_INFINITY,
  date: new Date(0),
  map: new Map([["key", 1]]),
  bytes: new Uint8Array([1, 2]),
  function: () => 1,
  symbol: Symbol("value"),
  convertsItself: { toJSON: () => ({ converted: true }) },
  toJsonField: { toJSON: "text" },
  prototypeKey: JSON.parse('{"__proto__":{"polluted":true}}') as unknown,
  withoutPrototype: Object.assign(Object.create(null), { key: 1 }) as unknown,
  loneSurrogate: "\ud83d",
  sparse,
  guarded: new Proxy(
    { key: 1 },
    {
      has: () => {
        throw new Error("not readable this way");
      },
    },
  ),
  deep: nested(400),
};
const names = Object.keys(unusual) as ReadonlyArray<keyof typeof unusual>;

tests(declarations, {
  "matches-json-round-trip": property(
    { json: Schema.Json, name: Schema.Literals(names) },
    ({ json, name }) =>
      Effect.sync(() => {
        const original = { json, list: [json, unusual[name]], [name]: unusual[name] };
        const copy = copyJson(original) as typeof original;
        expect(copy).toStrictEqual(JSON.parse(JSON.stringify(original)));
        expect(Object.getPrototypeOf(copy)).toBe(Object.prototype);
        const plain = copyJson({ list: [json] }) as { readonly list: ReadonlyArray<unknown> };
        expect(plain).toStrictEqual({ list: [JSON.parse(JSON.stringify(json))] });
        if (typeof json === "object" && json !== null) expect(plain.list[0]).not.toBe(json);
        expect(copyJson(unusual[name])).toStrictEqual(
          JSON.stringify(unusual[name]) === undefined
            ? undefined
            : JSON.parse(JSON.stringify(unusual[name])),
        );
        const target: Record<string, unknown> = { json };
        const changesWhenAsked = new Proxy(target, {
          has: (fields, key) => {
            delete fields["json"];
            return Reflect.has(fields, key);
          },
        });
        expect(copyJson(changesWhenAsked)).toStrictEqual({
          json: JSON.parse(JSON.stringify(json)),
        });
        expect(Object.keys(target)).toEqual(["json"]);
        const cycle: Record<string, unknown> = { json };
        cycle["self"] = cycle;
        expect(() => copyJson(cycle)).toThrow(TypeError);
      }),
  ),
});
