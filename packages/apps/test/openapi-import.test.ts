import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Arbitrary, Effect, Schema } from "effect";
import { compileOpenApiDocument } from "../src/implementation/openapi-compile.ts";
import { openapiToolsEffect } from "../src/implementation/openapi.ts";
import declarations from "./openapi-import.verifies.ts";

const choose = <A>(items: ReadonlyArray<A>) =>
  Arbitrary.schema(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: items.length - 1 })),
  ).pipe(Arbitrary.map((position) => items[position] as A));

const origin = "https://api.example.test";
const parameter = (name: string) => ({
  in: "path",
  name,
  required: true,
  schema: { type: "string" },
});
const responses = () => ({ "200": { description: "OK" } });

tests(declarations, {
  "callable-operations": property(
    {
      method: choose(["get", "head"]),
      invalid: choose(["{slug}", "{id?}", "{id", "id}", "{{id}}", "{}", ":id", "*id", "(\\d+)"]),
      value: choose(["5", "x&y", "#", "a/b", "a b", "%", "é"]),
    },
    ({ method, invalid, value }) =>
      Effect.gen(function* () {
        const broken = `/items/${invalid}`;
        const compiled = yield* compileOpenApiDocument(
          { name: "Import" },
          {
            openapi: "3.1.0",
            info: { title: "Import", version: "1" },
            servers: [{ url: origin }],
            components: {
              requestBodies: { mandatory: { required: true, content: { "application/json": {} } } },
            },
            paths: {
              [broken]: {
                [method]: {
                  operationId: "broken",
                  parameters: [parameter("id")],
                  responses: responses(),
                },
              },
              "/items/required": {
                [method]: {
                  operationId: "required",
                  requestBody: { $ref: "#/components/requestBodies/mandatory" },
                  responses: responses(),
                },
              },
              "/items(archived)/{id}:copy?limit={limit}&fixed={literal}#ignored": {
                parameters: [parameter("id"), parameter("project")],
                [method]: {
                  operationId: "copy",
                  summary: "Copy an item",
                  parameters: [parameter("limit")],
                  requestBody: { content: { "application/json": {} } },
                  responses: responses(),
                },
              },
            },
          },
          { pathPrefix: "/projects/{project}" },
        );
        expect(compiled.skipped).toMatchObject([
          { path: broken, code: "operation_path", method: method.toUpperCase() },
        ]);
        expect(compiled.operations.map(({ path }) => path)).toHaveLength(2);
        const sent: Request[] = [];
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
        const named = (name: string) =>
          Object.entries(tools).find(([key]) => key.split(".").at(-1) === name)?.[1];
        const tool = named("copy");
        const required = named("required");
        if (tool === undefined || required === undefined)
          return yield* Effect.die(new Error("Missing copy or required tool"));
        expect(required.description).toContain("so it is sent without one.");
        expect(tool.description).toBe(
          "Copy an item\nGET and HEAD requests omit the optional request body.",
        );
        yield* required.run(undefined, { path: { project: "one" } });
        const bodiless = sent.pop();
        expect(bodiless?.url).toBe(`${origin}/projects/one/items/required`);
        expect(bodiless?.body).toBeNull();
        yield* tool.run(undefined, { path: { project: "one", id: "7", limit: value } });
        expect(sent).toHaveLength(1);
        expect(sent[0]?.method).toBe(method.toUpperCase());
        expect(sent[0]?.body).toBeNull();
        expect(sent[0]?.url).toBe(
          `${origin}/projects/one/items(archived)/7:copy?limit=${encodeURIComponent(value)}&fixed=%7Bliteral%7D`,
        );
      }),
    {
      seed: 20261217,
      runs: 40,
      regressions: {
        "misnamed path": { method: "get", invalid: "{slug}", value: "5" },
        "optional marker": { method: "head", invalid: "{id?}", value: "#" },
        "empty name": { method: "get", invalid: "{}", value: "a b" },
        "named pattern": { method: "get", invalid: ":id(\\d+)", value: "a/b" },
        "named character class": { method: "get", invalid: ":id([0-9]+)", value: "5" },
        "named with suffix": { method: "head", invalid: ":id.json", value: "5" },
        "nested braces": { method: "head", invalid: "{{id}}", value: "x&y" },
      },
    },
  ),
});
