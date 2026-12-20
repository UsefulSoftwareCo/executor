import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import type { OpenapiOperation } from "../../src/internal/openapi/copied/contracts/openapi.ts";
import type { JsonObject } from "../../src/internal/openapi/copied/contracts/schema.ts";
import { preparedFor } from "../../src/internal/openapi/prepared.ts";

const operation = (name: string): OpenapiOperation => ({
  name,
  description: `Reads ${name}.`,
  method: "GET",
  path: `/${name}`,
  baseUrl: "https://api.example.test",
  openapi: "3.1.0",
  securitySchemes: {},
  request: { parameters: [], security: [], responses: {} },
  input: { type: "object", properties: { item: { $ref: "#/$defs/Item" } } },
});

/** Definitions whose JSON text is about `characters` long. */
const definitionsOf = (characters: number): Record<string, JsonObject> => ({
  Item: { type: "object", description: "x".repeat(characters) },
});

it.effect("a prepared operation is reused for the same revision and operation", () =>
  Effect.gen(function* () {
    const definitions = definitionsOf(10);
    const first = yield* preparedFor("reuse-r1", operation("items.get"), definitions);
    expect(yield* preparedFor("reuse-r1", operation("items.get"), definitions)).toBe(first);
    expect(
      yield* preparedFor("reuse-r2", operation("items.get"), definitions),
      "another revision of the same operation is prepared afresh",
    ).not.toBe(first);
  }),
);

it.effect("the prepared operations kept are bounded by count", () =>
  Effect.gen(function* () {
    const definitions = definitionsOf(10);
    const first = yield* preparedFor("count", operation("op-0"), definitions);
    for (let index = 1; index <= 128; index++)
      yield* preparedFor("count", operation(`op-${index}`), definitions);
    expect(
      yield* preparedFor("count", operation("op-0"), definitions),
      "the first operation was let go once 128 more had been prepared",
    ).not.toBe(first);
    const last = yield* preparedFor("count", operation("op-128"), definitions);
    expect(yield* preparedFor("count", operation("op-128"), definitions)).toBe(last);
  }),
);

it.effect("the prepared operations kept are bounded by the size of their definitions", () =>
  Effect.gen(function* () {
    const definitions = definitionsOf(1_500_000);
    const first = yield* preparedFor("size", operation("op-0"), definitions);
    const second = yield* preparedFor("size", operation("op-1"), definitions);
    for (let index = 2; index <= 4; index++)
      yield* preparedFor("size", operation(`op-${index}`), definitions);
    expect(
      yield* preparedFor("size", operation("op-0"), definitions),
      "five operations of 1.5 MB each still fit within 8 MB",
    ).toBe(first);
    for (let index = 5; index <= 6; index++)
      yield* preparedFor("size", operation(`op-${index}`), definitions);
    expect(
      yield* preparedFor("size", operation("op-1"), definitions),
      "the least recently used operation was let go once 8 MB was exceeded",
    ).not.toBe(second);
    expect(
      yield* preparedFor("size", operation("op-0"), definitions),
      "an operation used since is still kept",
    ).toBe(first);
    const newest = yield* preparedFor("size", operation("op-6"), definitions);
    expect(yield* preparedFor("size", operation("op-6"), definitions)).toBe(newest);
  }),
);

it.effect("an operation larger than the whole budget is prepared but not kept", () =>
  Effect.gen(function* () {
    const definitions = definitionsOf(9_000_000);
    const first = yield* preparedFor("oversized", operation("huge"), definitions);
    expect(yield* preparedFor("oversized", operation("huge"), definitions)).not.toBe(first);
  }),
);
