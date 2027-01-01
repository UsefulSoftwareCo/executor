import { property, tests, Violation } from "@executor-js/lab";
import { Arbitrary, Effect, Schema } from "effect";
import type { JsonObject, JsonValue } from "../src/contracts/schema.ts";
import { compileOpenApiDocument } from "../src/implementation/openapi-compile.ts";
import { openapiToolsEffect } from "../src/implementation/openapi.ts";
import declarations from "./openapi-deep-object.verifies.ts";

const origin = "https://api.example.test";
const form = "application/x-www-form-urlencoded";
const multipart = "multipart/form-data";

const choose = <A>(items: ReadonlyArray<A>) =>
  Arbitrary.schema(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: items.length - 1 })),
  ).pipe(Arbitrary.map((position) => items[position] as A));

const leaf = choose<JsonValue>(["price_1", "1.10", "a&b=c", "two words", "é#%[x]", "", 2, true]);

const style = { style: "deepObject", explode: true };
const properties = { value: {}, plain: { type: "string" } };
const encoding = { value: style };
const document = () => ({
  openapi: "3.1.0",
  info: { title: "Nested values", version: "1" },
  servers: [{ url: origin }],
  paths: {
    "/items": {
      get: {
        operationId: "listItems",
        parameters: [
          { name: "value", in: "query", ...style, schema: {} },
          { name: "plain", in: "query", schema: { type: "string" } },
        ],
        responses: { "200": { description: "ok" } },
      },
      post: {
        operationId: "createItem",
        requestBody: {
          content: Object.fromEntries(
            [form, multipart].map((type) => [
              type,
              { schema: { type: "object", properties }, encoding },
            ]),
          ),
        },
        responses: { "200": { description: "ok" } },
      },
    },
  },
});

const upstream = Effect.gen(function* () {
  const compiled = yield* compileOpenApiDocument({ name: "API" }, document(), {
    securitySchemes: {},
  });
  const sent: Array<Request> = [];
  const tools = yield* openapiToolsEffect({
    operations: compiled.operations,
    definitions: compiled.definitions,
    methods: {},
    oauth: [],
    fetch: (input, init) => {
      sent.push(new Request(input, init));
      return Promise.resolve(Response.json({}));
    },
  });
  const received = (name: string, input: JsonObject) =>
    Effect.gen(function* () {
      const tool = tools[name];
      if (tool === undefined) return yield* Effect.die(new Error(`${name} was not compiled`));
      sent.length = 0;
      yield* tool.run(undefined, input);
      const [request] = sent;
      if (request === undefined) return yield* Effect.die(new Error("nothing was sent"));
      const fields =
        request.method === "GET"
          ? new URL(request.url).searchParams
          : yield* Effect.promise(() => request.formData());
      return [...fields].map(([field, value]) => [field, String(value)] as const);
    });
  return { received };
});

const nestedFrom = (fields: ReadonlyArray<readonly [string, string]>) => {
  const root: Record<string, unknown> = {};
  for (const [name, value] of fields) {
    const keys = [...name.matchAll(/^[^[]+|\[([^\]]*)\]/g)].map((part) => part[1] ?? part[0]);
    let at = root;
    for (const key of keys.slice(0, -1)) at = (at[key] ??= {}) as Record<string, unknown>;
    at[keys.at(-1) ?? ""] = value;
  }
  return root;
};
const asFields = (value: JsonValue): unknown =>
  typeof value === "object" && value !== null
    ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, asFields(item)]))
    : String(value);

tests(declarations, {
  "every-level-named": property(
    {
      items: Arbitrary.array(leaf, { minLength: 1, maxLength: 3 }),
      nest: choose<(items: ReadonlyArray<JsonValue>) => JsonValue>([
        (items) => [...items],
        (items) => items.map((price) => ({ price, quantity: 1 })),
        (items) => ({ name: "Ann", tags: [...items] }),
        (items) => ({
          address: { line1: items[0] ?? "" },
          lines: [{ tax: { rates: [...items] } }],
        }),
        (items) => ({ first: items[0] ?? "" }),
      ]),
      plain: choose(["pro", "a&b"]),
      place: choose(["query", form, multipart]),
    },
    ({ items, nest, plain, place }, { setup }) =>
      Effect.gen(function* () {
        const values = { value: nest(items), plain };
        const fields =
          place === "query"
            ? yield* setup.received("items.listItems", { query: values })
            : yield* setup.received("items.createItem", { contentType: place, body: values });
        const got = nestedFrom(fields);
        if (
          Object.keys(got).length !== 2 ||
          got.plain !== plain ||
          JSON.stringify(got.value) !== JSON.stringify(asFields(values.value))
        )
          return yield* new Violation({
            message: `${JSON.stringify(values)} reached the API's ${place} as ${JSON.stringify(fields)}`,
          });
      }),
    { seed: 20261230, runs: 300, setup: upstream },
  ),
});
