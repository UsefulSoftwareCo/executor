import { expect } from "@effect/vitest";
import { property, tests, Violation } from "@executor-js/lab";
import { Arbitrary, Effect, Exit, Schema } from "effect";
import type { JsonObject, JsonValue } from "../src/contracts/schema.ts";
import { compileOpenApiDocument } from "../src/implementation/openapi-compile.ts";
import { openapiToolsEffect } from "../src/implementation/openapi.ts";
import { importedJsonSchema } from "../src/implementation/schema.ts";
import declarations from "./openapi-read-only.verifies.ts";

const seed = 20261229;
const origin = "https://api.example.test";

const choose = <A>(items: ReadonlyArray<A>) =>
  Arbitrary.schema(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: items.length - 1 })),
  ).pipe(Arbitrary.map((position) => items[position] as A));

const ref = (name: string): JsonObject => ({ $ref: `#/components/schemas/${name}` });

const marks = {
  none: { type: "string" },
  "on the property": { type: "string", readOnly: true },
  "on a schema it references": ref("Stamp"),
  "in its allOf": { allOf: [ref("Id"), { readOnly: true }] },
  "two references away": ref("Alias"),
} as const;
type Mark = keyof typeof marks;
const markNames = Object.keys(marks) as ReadonlyArray<Mark>;

const keys = ["id", "version", "name"] as const;
const properties = Arbitrary.all({
  id: choose(markNames),
  version: choose(markNames),
  name: choose(markNames),
});
type Properties = Readonly<Record<(typeof keys)[number], Mark>>;
const sentKeys = Arbitrary.all({
  id: choose([true, false]),
  version: choose([true, false]),
  name: choose([true, false]),
}).pipe(Arbitrary.map((sent) => keys.filter((key) => sent[key])));

const places = {
  body: { schema: ref("Item"), body: (item: JsonObject) => item },
  "nested in an array": {
    schema: { type: "object", properties: { items: { type: "array", items: ref("Item") } } },
    body: (item: JsonObject) => ({ items: [item] }),
  },
  "inherited through allOf": {
    schema: { allOf: [ref("Item"), { type: "object", properties: { kind: { type: "string" } } }] },
    body: (item: JsonObject) => ({ ...item, kind: "k" }),
  },
  "one of two shapes": {
    schema: { oneOf: [{ type: "string" }, ref("Item")] },
    body: (item: JsonObject) => item,
  },
  "required by a holder": {
    schema: { allOf: [ref("Optional")], required: [...keys] },
    body: (item: JsonObject) => item,
  },
} as const;

const imported = (declared: Properties, schema: JsonObject) =>
  Effect.gen(function* () {
    const shape = {
      type: "object",
      properties: Object.fromEntries(keys.map((key) => [key, marks[declared[key]]])),
    };
    const compiled = yield* compileOpenApiDocument(
      { name: "Read-only" },
      {
        openapi: "3.1.0",
        info: { title: "Read-only", version: "1" },
        servers: [{ url: origin }],
        components: {
          schemas: {
            Id: { type: "string" },
            Stamp: { type: "string", readOnly: true },
            Alias: ref("Stamp"),
            Optional: shape,
            Item: { ...shape, required: [...keys] },
            Change: {
              allOf: [ref("Optional")],
              properties: { id: { type: "string" } },
              required: ["id"],
            },
          },
        },
        paths: {
          "/groups/{group}/items": {
            post: {
              operationId: "createItem",
              parameters: [{ name: "group", in: "path", required: true, schema: ref("Stamp") }],
              requestBody: { required: true, content: { "application/json": { schema } } },
              responses: {
                "200": {
                  description: "Created",
                  content: { "application/json": { schema: ref("Item") } },
                },
              },
            },
          },
        },
      },
      {},
    );
    const sent: Array<Request> = [];
    const tools = yield* openapiToolsEffect({
      operations: compiled.operations,
      definitions: compiled.definitions,
      methods: {},
      oauth: [],
      fetch: (url, init) => {
        sent.push(new Request(url, init));
        return Promise.resolve(Response.json({}));
      },
    });
    const [tool] = Object.values(tools);
    if (tool === undefined) return yield* Effect.die(new Error("Missing tool"));
    const call = (input: JsonValue) =>
      Effect.gen(function* () {
        const accepted = Exit.isSuccess(yield* Effect.exit(tool.run(undefined, input)));
        const requests = sent.splice(0);
        return {
          accepted,
          bodies: yield* Effect.forEach(requests, (request) =>
            Effect.promise(() => request.json()),
          ),
        };
      });
    return { compiled, tool, call };
  });

const itemOf = (names: ReadonlyArray<string>): JsonObject =>
  Object.fromEntries(names.map((name) => [name, "v1"]));
const requiredIn = (schema: unknown, name: string) => {
  const { $defs } = schema as { readonly $defs: Record<string, { readonly required?: unknown }> };
  return $defs[name]?.required;
};

tests(declarations, {
  "read-only-not-required": property(
    {
      declared: properties,
      sent: sentKeys,
      place: choose(Object.keys(places) as ReadonlyArray<keyof typeof places>),
    },
    ({ declared, sent, place }, context) =>
      Effect.gen(function* () {
        const { tool, call } = yield* imported(declared, places[place].schema);
        const missing = keys.filter((key) => !sent.includes(key));
        if (!missing.every((key) => declared[key] !== "none")) return;
        for (const key of missing) context.reached(`left out, marked ${declared[key]}`);
        if (missing.length > 0) context.reached(place);
        const body = places[place].body(itemOf(sent));
        const { accepted, bodies } = yield* call({ path: { group: "g" }, body });
        if (!accepted)
          return yield* new Violation({
            message: `${JSON.stringify(body)} leaves out only read-only properties, but was refused`,
          });
        expect(bodies).toEqual([body]);
        if (place === "body")
          expect(requiredIn(importedJsonSchema(tool.input), "Item")).toEqual(
            keys.filter((key) => declared[key] === "none"),
          );
      }),
    {
      seed,
      runs: 300,
      mustReach: [
        ...Object.keys(places),
        ...markNames.filter((mark) => mark !== "none").map((mark) => `left out, marked ${mark}`),
      ],
    },
  ),
  "other-requirements-kept": property(
    {
      declared: properties,
      sent: sentKeys,
      place: choose(Object.keys(places) as ReadonlyArray<keyof typeof places>),
    },
    ({ declared, sent, place }, context) =>
      Effect.gen(function* () {
        const { compiled, tool, call } = yield* imported(declared, places[place].schema);
        const needed = keys.filter((key) => declared[key] === "none" && !sent.includes(key));
        if (needed.length > 0) {
          context.reached(place);
          const body = places[place].body(itemOf(sent));
          const { accepted } = yield* call({ path: { group: "g" }, body });
          if (accepted)
            return yield* new Violation({
              message: `${JSON.stringify(body)} was sent without ${needed.join(" and ")}`,
            });
        }
        const complete = places[place].body(itemOf(keys));
        expect((yield* call({ path: { group: "g" }, body: complete })).accepted).toBe(true);
        expect((yield* call({ path: {}, body: complete })).accepted).toBe(false);
        expect((yield* call({ path: { group: "g" } })).accepted).toBe(false);

        const change = yield* imported(declared, ref("Change"));
        const changing = (body: JsonValue) => change.call({ path: { group: "g" }, body });
        expect((yield* changing({ name: "v1" })).accepted).toBe(false);
        expect((yield* changing({ id: "v1" })).accepted).toBe(true);

        expect(requiredIn(tool.outputSchema, "Item")).toEqual([...keys]);
        expect(compiled.definitions.Item?.required).toEqual([...keys]);
      }),
    { seed, runs: 200, mustReach: Object.keys(places) },
  ),
});
