import { property, tests, Violation } from "@executor-js/lab";
import { Arbitrary, Effect, Exit, Schema } from "effect";
import type { JsonObject, JsonValue } from "../src/contracts/schema.ts";
import { compileOpenApiDocument } from "../src/implementation/openapi-compile.ts";
import { openapiToolsEffect, prepareOpenapiOperation } from "../src/implementation/openapi.ts";
import { jsonSchema } from "../src/implementation/schema.ts";
import declarations from "./openapi-overlaps.verifies.ts";

const seed = 20261228;
const origin = "https://api.example.test";

const choose = <A>(items: ReadonlyArray<A>) =>
  Arbitrary.schema(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: items.length - 1 })),
  ).pipe(Arbitrary.map((position) => items[position] as A));

const keys = ["id", "name", "kind"] as const;
type Key = (typeof keys)[number];
type Alternative = {
  types: Partial<Record<Key, "string" | "integer">>;
  required: Array<Key>;
  closed: boolean;
};
type Value = Partial<Record<Key, string | number>>;

const present = <A>(entries: Readonly<Record<Key, A | undefined>>) =>
  Object.fromEntries(Object.entries(entries).filter(([, entry]) => entry !== undefined)) as Partial<
    Record<Key, A>
  >;
const perKey = <A>(item: Arbitrary.Arbitrary<A>) =>
  Arbitrary.all({ id: item, name: item, kind: item });

const alternatives = Arbitrary.array(
  Arbitrary.all({
    types: perKey(choose([undefined, "string", "integer"] as const)).pipe(Arbitrary.map(present)),
    required: perKey(choose([undefined, true])).pipe(
      Arbitrary.map((entry) => Object.keys(present(entry)) as Array<Key>),
    ),
    closed: choose([false, true]),
  }),
  { minLength: 2, maxLength: 3 },
);
const values = perKey(choose([undefined, "a", 1])).pipe(Arbitrary.map(present));

const schemaOf = ({ types, required, closed }: Alternative): JsonObject => ({
  type: "object",
  properties: Object.fromEntries(Object.entries(types).map(([key, type]) => [key, { type }])),
  required: [...required],
  ...(closed ? { additionalProperties: false } : {}),
});
const alternativeAccepts = ({ types, required, closed }: Alternative, value: Value) =>
  required.every((key) => value[key] !== undefined) &&
  (Object.keys(value) as Array<Key>).every((key) => {
    const type = types[key];
    return type === undefined
      ? !closed
      : type === (typeof value[key] === "number" ? "integer" : "string");
  });

const places = {
  body: { schema: (union: JsonObject): JsonObject => union, body: (value: Value) => value },
  "array items": {
    schema: (union: JsonObject): JsonObject => ({ type: "array", items: union }),
    body: (value: Value) => [value],
  },
  "a shared schema": {
    schema: (): JsonObject => ({
      type: "object",
      properties: { item: { $ref: "#/components/schemas/Union" } },
      required: ["item"],
    }),
    body: (value: Value) => ({ item: value }),
  },
  "beside its own anyOf": {
    schema: (union: JsonObject): JsonObject => ({
      ...union,
      anyOf: [{ type: "object" }, { type: "string" }],
    }),
    body: (value: Value) => value,
  },
  "one alternative of another union": {
    schema: (union: JsonObject): JsonObject => ({
      oneOf: [{ type: "string" }, { allOf: [union] }],
    }),
    body: (value: Value) => value,
  },
} as const;

const callWith = (schema: JsonObject, union: JsonObject, body: JsonValue) =>
  Effect.gen(function* () {
    const compiled = yield* compileOpenApiDocument(
      { name: "Overlaps" },
      {
        openapi: "3.1.0",
        info: { title: "Overlaps", version: "1" },
        servers: [{ url: origin }],
        components: { schemas: { Union: union } },
        paths: {
          "/items": {
            post: {
              operationId: "createItem",
              requestBody: { required: true, content: { "application/json": { schema } } },
              responses: { "204": { description: "Created" } },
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
        return Promise.resolve(new Response(null, { status: 204 }));
      },
    });
    const [tool] = Object.values(tools);
    const [operation] = compiled.operations;
    if (tool === undefined || operation === undefined)
      return yield* Effect.die(new Error("Missing tool"));
    const called = yield* Effect.exit(tool.run(undefined, { body }));
    const { input } = yield* prepareOpenapiOperation(operation, compiled.definitions);
    const decoded = yield* Effect.exit(Schema.decodeUnknownEffect(input)({ body }));
    return {
      called: Exit.isSuccess(called),
      problems: Exit.isSuccess(decoded) ? "" : String(decoded.cause),
      bodies: yield* Effect.forEach(sent, (request) => Effect.promise(() => request.json())),
    };
  });

type Example = { alternatives: Array<Alternative>; value: Value; place: keyof typeof places };
const inline = { name: "Staff", kind: "allow" };
const cloudflarePolicy: Example = {
  alternatives: [
    { types: { id: "string", kind: "string" }, required: [], closed: false },
    { types: { name: "string", kind: "string" }, required: ["name", "kind"], closed: false },
  ],
  value: inline,
  place: "array items",
};

const exactOnlyGuards = {
  not: (union: JsonObject): JsonObject => ({ type: "object", not: union }),
  "a condition": (union: JsonObject): JsonObject => ({
    type: "object",
    if: union,
    // oxlint-disable-next-line unicorn/no-thenable -- JSON Schema's `then` keyword, never awaited
    then: { required: ["mode"] },
  }),
  "a condition that reads evaluated keys": (union: JsonObject): JsonObject => ({
    type: "object",
    anyOf: [{ properties: { id: true } }, { allOf: [union], properties: { name: true } }],
    if: { unevaluatedProperties: false },
    // oxlint-disable-next-line unicorn/no-thenable -- JSON Schema's `then` keyword, never awaited
    then: { required: ["mode"] },
  }),
} as const;

tests(declarations, {
  "any-match-sent": property(
    {
      alternatives,
      value: values,
      place: choose(Object.keys(places) as ReadonlyArray<keyof typeof places>),
    },
    ({ alternatives, value, place }, context) =>
      Effect.gen(function* () {
        const union = { oneOf: alternatives.map(schemaOf) };
        const body = places[place].body(value) as JsonValue;
        const { called, bodies, problems } = yield* callWith(
          places[place].schema(union),
          union,
          body,
        );
        const count = alternatives.filter((alternative) =>
          alternativeAccepts(alternative, value),
        ).length;
        context.reached(`${Math.min(count, 2)} matched in ${place}`);
        if (called !== count > 0)
          return yield* new Violation({
            message: `${count} alternatives accept the value, but the call was ${called ? "sent" : `refused: ${problems}`}`,
          });
        if (JSON.stringify(bodies) !== JSON.stringify(count > 0 ? [body] : []))
          return yield* new Violation({
            message: `${JSON.stringify(body)} reached the service as ${JSON.stringify(bodies)}`,
          });
        if (count === 0 && !/Expected|Missing key|Unexpected key/.test(problems))
          return yield* new Violation({ message: `The refusal says nothing useful: ${problems}` });
        if (/Exactly one/.test(problems))
          return yield* new Violation({
            message: `The refusal asks for exactly one match: ${problems}`,
          });
      }),
    {
      seed,
      runs: 400,
      regressions: {
        "Cloudflare inline Access policy": cloudflarePolicy,
        "Vercel git provider check source": {
          alternatives: [
            { types: { id: "string", kind: "string" }, required: [], closed: true },
            { types: { kind: "string" }, required: ["kind"], closed: false },
            {
              types: { name: "string", kind: "string" },
              required: ["name", "kind"],
              closed: false,
            },
          ],
          value: { kind: "git-provider", name: "ci" },
          place: "body",
        },
      },
      mustReach: Object.keys(places).flatMap((place) =>
        [0, 1, 2].map((count) => `${count} matched in ${place}`),
      ),
    },
  ),
  "exact-match-kept": property(
    {
      alternatives,
      value: values,
      guard: choose(Object.keys(exactOnlyGuards) as ReadonlyArray<keyof typeof exactOnlyGuards>),
    },
    ({ alternatives, value, guard }, context) =>
      Effect.gen(function* () {
        const union = { oneOf: alternatives.map(schemaOf) };
        const schema = exactOnlyGuards[guard](union);
        const exactlyAccepts = (candidate: JsonObject) =>
          Effect.exit(Effect.try(() => jsonSchema(candidate).parse(value))).pipe(
            Effect.map(Exit.isSuccess),
          );
        if (!(yield* exactlyAccepts(schema))) return;
        context.reached(guard);
        const asAnyOf = { anyOf: union.oneOf };
        if (!(yield* exactlyAccepts(exactOnlyGuards[guard](asAnyOf))))
          context.reached(`${guard}, only when exact`);
        const { called, problems } = yield* callWith(schema, union, value as JsonValue);
        if (!called)
          return yield* new Violation({
            message: `Exact oneOf accepts the value, but it was refused: ${problems}`,
          });
      }),
    {
      seed,
      runs: 400,
      mustReach: Object.keys(exactOnlyGuards).flatMap((guard) => [
        guard,
        `${guard}, only when exact`,
      ]),
    },
  ),
});
