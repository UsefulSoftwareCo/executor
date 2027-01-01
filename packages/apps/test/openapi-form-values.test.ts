import { property, tests, Violation } from "@executor-js/lab";
import { Arbitrary, Effect, Schema } from "effect";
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
                  },
                },
              },
            },
          },
          responses: { "204": { description: "sent" } },
        },
      },
    ]),
  ),
});

const upstream = Effect.gen(function* () {
  const compiled = yield* compileOpenApiDocument({ name: "API" }, document(), {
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
  const send = (index: number, body: { readonly text: string; readonly list: [string] }) =>
    Effect.gen(function* () {
      const tool = tools[`forms.sendForm${index}`];
      if (tool === undefined) return yield* Effect.die(new Error("The form was not compiled"));
      received.length = 0;
      yield* tool.run(undefined, { body });
      return received[0];
    });
  return { send };
});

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
});
