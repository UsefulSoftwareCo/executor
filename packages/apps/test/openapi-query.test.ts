import { property, tests, Violation } from "@executor-js/lab";
import { Arbitrary, Effect, Schema } from "effect";
import { OpenapiError } from "../src/contracts/openapi.ts";
import type { JsonObject } from "../src/contracts/schema.ts";
import { compileOpenApiDocument } from "../src/implementation/openapi-compile.ts";
import { openapiToolsEffect } from "../src/implementation/openapi.ts";
import declarations from "./openapi-query.verifies.ts";

const seed = 20261210;
const origin = "https://api.example.test";

const between = (minimum: number, maximum: number) =>
  Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum, maximum })));

const choose = <A>(items: ReadonlyArray<A>) =>
  between(0, items.length - 1).pipe(Arbitrary.map((position) => items[position] as A));

const text = (characters: ReadonlyArray<string>, minLength = 1) =>
  Arbitrary.array(choose(characters), { minLength, maxLength: 6 }).pipe(
    Arbitrary.map((parts) => parts.join("")),
  );

const anyCharacters = [
  "a",
  "Z",
  "0",
  " ",
  ",",
  "/",
  ":",
  "&",
  "=",
  "+",
  "?",
  "#",
  "%",
  "[",
  "]",
  "|",
  "*",
  "'",
  "~",
  "é",
] as const;

const reservedCharacters = [
  "a",
  "Z",
  "0",
  "/",
  ":",
  "@",
  "!",
  "$",
  "'",
  "(",
  ")",
  "*",
  "+",
  ",",
  ";",
  "?",
  "-",
  "~",
  " ",
  "[",
  "]",
  "{",
  "}",
  "|",
  "^",
  "`",
  "\\",
  "é",
] as const;

const list = { type: "array", items: { type: "string" } };
const document = () => ({
  openapi: "3.1.0",
  info: { title: "Query styles", version: "1" },
  servers: [{ url: origin }],
  paths: {
    "/items": {
      get: {
        operationId: "listItems",
        parameters: [
          { name: "tags", in: "query", style: "form", explode: false, schema: list },
          { name: "ids", in: "query", style: "form", explode: true, schema: list },
          { name: "q", in: "query", schema: { type: "string" } },
          { name: "path", in: "query", allowReserved: true, schema: { type: "string" } },
        ],
        responses: {
          "200": {
            description: "ok",
            content: { "application/json": { schema: { type: "object" } } },
          },
        },
      },
    },
  },
});

const upstream = Effect.gen(function* () {
  const compiled = yield* compileOpenApiDocument({ name: "API" }, document(), {
    allowedOrigin: origin,
    securitySchemes: {},
  });
  const sent: Array<string> = [];
  const tools = yield* openapiToolsEffect({
    operations: compiled.operations,
    definitions: compiled.definitions,
    methods: {},
    oauth: [],
    fetch: (input) => {
      sent.push(input instanceof Request ? input.url : String(input));
      return Promise.resolve(Response.json({}));
    },
  });
  const tool = tools["items.listItems"];
  if (tool === undefined) return yield* Effect.die(new Error("items.listItems was not compiled"));
  const call = (query: JsonObject) =>
    Effect.gen(function* () {
      sent.length = 0;
      const result = yield* Effect.result(tool.run(undefined, { query }));
      return { result, sent: [...sent] };
    });
  return { call };
});

const queryCharacter = /^(?:[A-Za-z0-9\-._~!$&'()*+,;=:@/?]|%[0-9A-F]{2})$/u;
const unescapedReserved = /^[A-Za-z0-9\-._~!$()*+,;:@/?]$/u;

const percentEncoded = (character: string) =>
  [...new TextEncoder().encode(character)]
    .map((byte) => `%${byte.toString(16).toUpperCase().padStart(2, "0")}`)
    .join("");

const parts = (query: string) =>
  query === ""
    ? []
    : query.split("&").map((part) => {
        const equals = part.indexOf("=");
        return equals === -1
          ? { key: part, value: undefined }
          : { key: part.slice(0, equals), value: part.slice(equals + 1) };
      });

const tokens = (query: string) => query.match(/%[0-9A-Fa-f]{2}|[^%]|%/gu) ?? [];

const same = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) =>
  left.length === right.length && left.every((value, index) => value === right[index]);

tests(declarations, {
  "query-sent-as-serialized": property(
    {
      tags: Arbitrary.array(text(anyCharacters), { maxLength: 3 }),
      ids: Arbitrary.array(text(anyCharacters), { maxLength: 3 }),
      q: Arbitrary.array(text(anyCharacters), { maxLength: 1 }),
      path: Arbitrary.array(text(reservedCharacters), { maxLength: 1 }),
    },
    ({ tags, ids, q, path }, { setup }) =>
      Effect.gen(function* () {
        const query = {
          ...(tags.length === 0 ? {} : { tags }),
          ...(ids.length === 0 ? {} : { ids }),
          ...(q[0] === undefined ? {} : { q: q[0] }),
          ...(path[0] === undefined ? {} : { path: path[0] }),
        };
        const described = JSON.stringify(query);
        const { result, sent } = yield* setup.call(query);
        if (result._tag === "Failure" || sent.length !== 1 || sent[0] === undefined)
          return yield* new Violation({
            message: `${described} sent ${sent.length} requests and ended ${JSON.stringify(result)}`,
          });
        const url = sent[0];
        const raw = url.includes("?") ? url.slice(url.indexOf("?") + 1) : "";
        const outside = tokens(raw).filter((token) => !queryCharacter.test(token));
        if (outside.length > 0)
          return yield* new Violation({
            message: `${described} was sent as ${JSON.stringify(url)}, whose query holds ${JSON.stringify(outside)} that a URI query cannot`,
          });
        const sentParts = parts(raw);
        const named = (key: string) => sentParts.filter((part) => part.key === key);
        const fail = (what: string) =>
          new Violation({ message: `${described} was sent as ${JSON.stringify(url)}: ${what}` });
        const unknown = sentParts.filter(
          (part) => !["tags", "ids", "q", "path"].includes(part.key),
        );
        if (unknown.length > 0) return yield* fail(`unexpected parts ${JSON.stringify(unknown)}`);
        const tagParts = named("tags");
        if (tags.length === 0 ? tagParts.length !== 0 : tagParts.length !== 1)
          return yield* fail(`tags sent ${tagParts.length} times`);
        const tagValue = tagParts[0]?.value;
        if (tagValue !== undefined && !same(tagValue.split(",").map(decodeURIComponent), tags))
          return yield* fail(
            `tags ${JSON.stringify(tagValue)} is not each item joined by a bare comma`,
          );
        const idValues = named("ids").map((part) => decodeURIComponent(part.value ?? ""));
        if (!same(idValues, ids)) return yield* fail(`ids decode to ${JSON.stringify(idValues)}`);
        const qParts = named("q");
        if (q[0] === undefined ? qParts.length !== 0 : qParts.length !== 1)
          return yield* fail(`q sent ${qParts.length} times`);
        const qValue = qParts[0]?.value;
        if (qValue !== undefined && decodeURIComponent(qValue) !== q[0])
          return yield* fail(
            `q ${JSON.stringify(qValue)} decodes to ${decodeURIComponent(qValue)}`,
          );
        const pathParts = named("path");
        if (path[0] === undefined ? pathParts.length !== 0 : pathParts.length !== 1)
          return yield* fail(`path sent ${pathParts.length} times`);
        if (path[0] !== undefined) {
          const expected = [...path[0]]
            .map((character) =>
              unescapedReserved.test(character) ? character : percentEncoded(character),
            )
            .join("");
          if (pathParts[0]?.value !== expected)
            return yield* fail(
              `the allowReserved path is ${JSON.stringify(pathParts[0]?.value)}, not ${JSON.stringify(expected)}`,
            );
        }
      }),
    {
      seed,
      runs: 400,
      setup: upstream,
      regressions: {
        "unexploded-list": { tags: ["red", "blue"], ids: [], q: [], path: [] },
        "comma-in-item": { tags: ["red,blue", "green"], ids: [], q: [], path: [] },
        "repeated-keys": { tags: [], ids: ["a", "a", "b"], q: [], path: [] },
        space: { tags: [], ids: [], q: ["two words"], path: [] },
        "form-delimiters": { tags: [], ids: [], q: ["a&b=c/d?e#f+g"], path: [] },
        reserved: { tags: [], ids: [], q: [], path: ["a/b:c"] },
        "outside-a-query": { tags: [], ids: [], q: [], path: ["[x]{y}|^`\\z"] },
      },
    },
  ),
  "reserved-hash-refused": property(
    {
      before: text(reservedCharacters, 0),
      after: text(reservedCharacters, 0),
    },
    ({ before, after }, { setup }) =>
      Effect.gen(function* () {
        const value = `${before}#${after}`;
        const { result, sent } = yield* setup.call({ tags: ["a", "b"], path: value });
        if (sent.length > 0)
          return yield* new Violation({
            message: `${JSON.stringify(value)} was sent as ${JSON.stringify(sent)}`,
          });
        if (
          result._tag !== "Failure" ||
          !Schema.is(OpenapiError)(result.failure) ||
          result.failure.reason !== "invalid_input"
        )
          return yield* new Violation({
            message: `${JSON.stringify(value)} ended ${JSON.stringify(result)}, not an invalid_input refusal`,
          });
      }),
    {
      seed,
      runs: 100,
      setup: upstream,
      regressions: {
        middle: { before: "x", after: "y" },
        end: { before: "x", after: "" },
        alone: { before: "", after: "" },
      },
    },
  ),
});
