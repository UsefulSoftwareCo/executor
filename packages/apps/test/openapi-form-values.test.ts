import { expect } from "@effect/vitest";
import { property, tests, Violation } from "@executor-js/lab";
import { Arbitrary, Effect, Schema } from "effect";
import type { JsonValue } from "../src/contracts/schema.ts";
import { compileOpenApiDocument } from "../src/implementation/openapi-compile.ts";
import { openapiToolsEffect } from "../src/implementation/openapi.ts";
import declarations from "./openapi-form-values.verifies.ts";

const seed = 20270101;
const origin = "https://api.example.test";
const media = ["application/x-www-form-urlencoded", "multipart/form-data"] as const;

const between = (minimum: number, maximum: number) =>
  Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum, maximum })));

const choose = <A>(items: ReadonlyArray<A>) =>
  between(0, items.length - 1).pipe(Arbitrary.map((position) => items[position] as A));

const pieces = (items: ReadonlyArray<string>, maxLength: number) =>
  Arbitrary.array(choose(items), { maxLength }).pipe(Arbitrary.map((parts) => parts.join("")));

const text = Arbitrary.all({
  numeric: choose([true, false]),
  digits: pieces(["0", "1", "9", "00", "12345678901234567890", ".", "-", "e"], 4),
  mixed: pieces(["a", "1.0", " ", '"', "{", "}", "[", "]", ":", ",", "null", "true", "&", "é"], 6),
}).pipe(Arbitrary.map(({ numeric, digits, mixed }) => (numeric ? digits : mixed)));

const document = () => ({
  openapi: "3.1.0",
  info: { title: "Form values", version: "1" },
  servers: [{ url: origin }],
  paths: Object.fromEntries(
    media.map((type, index) => [
      `/forms/${index}`,
      {
        post: {
          operationId: `sendForm${index}`,
          requestBody: {
            required: true,
            content: {
              [type]: {
                schema: {
                  type: "object",
                  properties: {
                    text: { type: "string" },
                    list: { type: "array", items: { type: "string" } },
                    nullable: { type: ["array", "null"], items: { type: "string" } },
                    optional: {
                      anyOf: [{ type: "array", items: { type: "string" } }, { type: "null" }],
                    },
                    value: {},
                    json: {},
                    file: { type: "string", format: "binary" },
                  },
                },
                encoding: { json: { contentType: "application/json" } },
              },
            },
          },
          responses: { "204": { description: "sent" } },
        },
      },
    ]),
  ),
});

const swagger2 = () => ({
  swagger: "2.0",
  info: { title: "Form values", version: "1" },
  host: new URL(origin).host,
  schemes: ["https"],
  paths: Object.fromEntries(
    media.map((type, index) => [
      `/forms/${index}`,
      {
        post: {
          operationId: `sendForm${index}`,
          consumes: [type],
          parameters: [{ in: "formData", name: "list", type: "array", items: { type: "string" } }],
          responses: { "204": { description: "sent" } },
        },
      },
    ]),
  ),
});

const sending = (definition: () => Readonly<Record<string, JsonValue>>) =>
  Effect.gen(function* () {
    const compiled = yield* compileOpenApiDocument({ name: "API" }, definition(), {
      allowedOrigin: origin,
      securitySchemes: {},
    });
    const received: Array<Array<[string, unknown]>> = [];
    const tools = yield* openapiToolsEffect({
      operations: compiled.operations,
      definitions: compiled.definitions,
      methods: {},
      oauth: [],
      fetch: async (input, init) => {
        received.push([...(await new Request(input, init).formData())]);
        return new Response(null, { status: 204 });
      },
    });
    const send = (index: number, body: Readonly<Record<string, JsonValue>>) =>
      Effect.gen(function* () {
        const tool = tools[`forms.sendForm${index}`];
        if (tool === undefined) return yield* Effect.die(new Error("The form was not compiled"));
        received.length = 0;
        yield* tool.run(undefined, { body });
        return received[0];
      });
    return { send };
  });
const upstream = sending(document);

const textOf = (received: Array<[string, unknown]> | undefined) =>
  Effect.forEach(received ?? [], ([name, value]) =>
    value instanceof Blob
      ? Effect.map(
          Effect.promise(() => value.text()),
          (content): [string, unknown] => [name, content],
        )
      : Effect.succeed<[string, unknown]>([name, value]),
  );

const kept: ReadonlyArray<readonly [value: JsonValue, sent: string]> = [
  ["plain & simple", "plain & simple"],
  ["", ""],
  [1.5, "1.5"],
  [true, "true"],
  [null, "null"],
  [[], ""],
  [[7], "7"],
  [["a", "b"], "a,b"],
  [[1, 2], "1,2"],
  [[{ a: 1 }, { b: "x" }], '[{"a":1},{"b":"x"}]'],
  [{ a: [1, 2], b: "x" }, '{"a":[1,2],"b":"x"}'],
];

tests(declarations, {
  "strings-sent-as-given": property(
    { text, item: text },
    ({ text, item }, { setup }) =>
      Effect.gen(function* () {
        for (const [index, type] of media.entries()) {
          const received = yield* setup.send(index, { text, list: [item] });
          const expected = [
            ["text", text],
            ["list", item],
          ];
          if (JSON.stringify(received) !== JSON.stringify(expected))
            return yield* new Violation({
              message: `${type} sent ${JSON.stringify(expected)} as ${JSON.stringify(received)}`,
            });
        }
      }),
    {
      seed,
      runs: 300,
      setup: upstream,
      regressions: {
        "trailing-zero": { text: "1503435956.000240", item: "1.10" },
        "long-id": { text: "12345678901234567890", item: "12345678901234567890" },
        "json-text": { text: '{ "a": 1.0 }', item: "null" },
      },
    },
  ),
  "list-items-sent-as-fields": property(
    {
      form: between(0, 1),
      field: choose(["list", "nullable", "optional"]),
      items: Arbitrary.array(text, { maxLength: 3 }),
    },
    ({ form, field, items }, { setup }) =>
      Effect.gen(function* () {
        const received = yield* setup.send(form, { [field]: items });
        expect(received).toEqual(items.map((item) => [field, item]));
        if (field !== "list") expect(yield* setup.send(form, { [field]: null })).toEqual([]);
      }),
    {
      seed,
      runs: 100,
      setup: upstream,
      regressions: {
        "two-items": { form: 0, field: "list", items: ["initiated", "ringing"] },
        "two-parts": { form: 1, field: "list", items: ["a,b", "c"] },
        "no-items": { form: 0, field: "list", items: [] },
        "nullable-list": { form: 0, field: "nullable", items: ["a", "b"] },
        "optional-list": { form: 1, field: "optional", items: ["a", "b"] },
      },
    },
  ),
  "swagger-2-list-stays-joined": property(
    { form: between(0, 1) },
    ({ form }, { setup }) =>
      Effect.gen(function* () {
        expect(yield* setup.send(form, { list: ["a", "b"] })).toEqual([["list", "a,b"]]);
      }),
    { seed, runs: 5, setup: sending(swagger2) },
  ),
  "other-values-unchanged": property(
    { form: between(0, 1), position: between(0, kept.length - 1) },
    ({ form, position }, { setup }) =>
      Effect.gen(function* () {
        const [value, sent] = kept[position] ?? ["", ""];
        const withFile = form === 1;
        const received = yield* setup.send(form, {
          value,
          ...(withFile ? { file: btoa("1.50") } : {}),
        });
        expect(yield* textOf(received)).toEqual([
          ["value", sent],
          ...(withFile ? [["file", "1.50"]] : []),
        ]);
      }),
    { seed, runs: 100, setup: upstream },
  ),
  "json-list-stays-a-list": property(
    {
      form: between(0, 1),
      json: choose<JsonValue>([[1], ["1.50"], [], [1, 2], [[1]], { a: [1] }]),
    },
    ({ form, json }, { setup }) =>
      Effect.gen(function* () {
        const received = yield* setup.send(form, { json });
        expect(yield* textOf(received)).toEqual([["json", JSON.stringify(json)]]);
      }),
    {
      seed,
      runs: 50,
      setup: upstream,
      regressions: { "a list of one number": { form: 0, json: [1] } },
    },
  ),
});
