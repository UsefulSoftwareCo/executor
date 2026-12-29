import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { notesOverStorage, notesStorage, type ListedTool } from "../testing/direct-listing.ts";
import declarations from "./direct-listing.verifies.ts";

const Definitions = Schema.Literals(["none", "empty", "own", "shared", "not an object"]);
const Shape = Schema.Struct({
  properties: Schema.Array(
    Schema.Literals([
      "zeta",
      "alpha",
      "10",
      "2",
      "a longer name",
      "ünï",
      'quo"te\\',
      "outputSchema",
    ]),
  ),
  value: Schema.Json,
  input: Definitions,
  output: Schema.Literals(["no schema", ...Definitions.literals]),
  readOnly: Schema.Literals([true, false, "unknown"]),
  title: Schema.Boolean,
});
type Shape = typeof Shape.Type;
const Shapes = Schema.Array(Shape).check(Schema.isBetweenLength(1, 8));

const inputOnly = { title: "input only", default: null, enum: [null, 1.5] };
const note = { type: ["object", "null"], properties: { zeta: {}, a: { default: null } } };
const definitions = (kind: typeof Definitions.Type, side: string) =>
  ({
    none: {},
    empty: { $defs: {} },
    own: { $defs: { Own: { ...inputOnly, title: `${side} only` } } },
    shared: { $defs: { Note: note, Own: { type: "string", description: `${side} text` } } },
    "not an object": { $defs: [null] },
  })[kind];

const toolOf = (shape: Shape, index: number): ListedTool => ({
  name: `op_${String(index).padStart(3, "0")}`,
  ...(shape.title ? { title: `Tool ${index}` } : {}),
  description: `Operation ${index}.\n"Quoted" – ünï`,
  inputSchema: {
    type: "object",
    required: shape.properties.slice(0, 1),
    properties: Object.fromEntries(
      shape.properties.map((name) => [
        name,
        { title: name, type: ["string", "null"], default: null, examples: [shape.value] },
      ]),
    ),
    ...definitions(shape.input, "input"),
    additionalProperties: false,
  },
  ...(shape.output === "no schema"
    ? {}
    : {
        outputSchema: {
          type: "object",
          properties: { answered: { type: "string", description: `Output of ${index}` } },
          ...definitions(shape.output, "output"),
        },
      }),
  ...(shape.readOnly === "unknown" ? {} : { readOnly: shape.readOnly }),
});

const everyKind = Definitions.literals.flatMap((input) =>
  Shape.fields.output.literals.map((output): Shape => ({
    properties: ["zeta", "10", "alpha", "2", "outputSchema"],
    value: { b: null, a: [1, null], "": 1e21 },
    input,
    output,
    readOnly: input === "own" ? "unknown" : output === "own",
    title: output !== "shared",
  })),
);
const namesOf = (listed: ReadonlyArray<{ readonly name: string }>) =>
  listed.map(({ name }) => name).filter((name) => name.startsWith("notes_"));

tests(declarations, {
  "listing-is-the-same-text": property(
    { shapes: Shapes },
    ({ shapes }) =>
      Effect.gen(function* () {
        const { session } = yield* notesOverStorage(shapes.map(toolOf));
        const now = yield* session("all-tools");
        const whole = yield* session("all-tools", { whole: true });

        expect(yield* now.list).toBe(yield* whole.list);
        expect(whole.read.flatMap((page) => page.items)).toHaveLength(shapes.length);
      }).pipe(Effect.provide(notesStorage)),
    {
      runs: 3,
      regressions: {
        "every pair of input and output definitions, over two pages": {
          shapes: Array.from({ length: 4 }, () => everyKind).flat(),
        },
      },
    },
  ),
  "shared-definitions-stay-listed": property(
    { shapes: Shapes },
    ({ shapes }) =>
      Effect.gen(function* () {
        const tools = [...everyKind, ...shapes.map((shape) => ({ ...shape, value: null }))].map(
          toolOf,
        );
        const { session } = yield* notesOverStorage(tools);
        const mcp = yield* session("all-tools");
        const listed = yield* mcp.listed;

        expect(namesOf(listed)).toEqual(tools.map((tool) => `notes_${tool.name}`));
        for (const [index, tool] of tools.entries())
          expect(Object(listed[index]?.inputSchema)["$defs"], tool.name).toEqual(
            tool.inputSchema["$defs"],
          );
        for (const { tool } of mcp.read.flatMap((page) => page.items))
          expect(Object.keys(tool)).not.toContain("outputSchema");
        expect(
          mcp.read.flatMap((page) => page.definitions.map(([, , definition]) => definition)),
        ).toEqual(expect.arrayContaining([note, inputOnly]));
        expect(JSON.stringify(mcp.read)).not.toMatch(/output (only|text)/);
      }).pipe(Effect.provide(notesStorage)),
    { runs: 2 },
  ),
  "unreadable-text-hides-no-tool": property(
    {
      text: Schema.Literals(["\u0000", "\ud800", "\udc00", "\\u0000", "\\ud800", "\u{1f600}"]),
      as: Schema.Literals(["description", "key"]),
    },
    ({ text, as }) =>
      Effect.gen(function* () {
        const tools = everyKind.map((shape, index) =>
          toolOf(index % 7 === 0 ? { ...shape, value: { [as]: text, [text]: as } } : shape, index),
        );
        const { session } = yield* notesOverStorage(tools);
        const now = yield* session("all-tools");
        const whole = yield* session("all-tools", { whole: true });

        expect(namesOf(yield* now.listed)).toEqual(tools.map((tool) => `notes_${tool.name}`));
        expect(yield* now.list).toBe(yield* whole.list);
      }).pipe(Effect.provide(notesStorage)),
    {
      runs: 1,
      regressions: {
        NUL: { text: "\u0000", as: "key" },
        "half a surrogate pair": { text: "\ud800", as: "description" },
      },
    },
  ),
  "signatures-keep-output-types": property(
    {
      input: Schema.Literals(["none", "empty", "own", "shared"]),
      output: Schema.Literals(["none", "empty", "own", "shared"]),
    },
    ({ input, output }) =>
      Effect.gen(function* () {
        const { session } = yield* notesOverStorage([
          toolOf({ ...everyKind[0]!, input, output }, 0),
        ]);
        const mcp = yield* session("legacy");
        const signature = expect.stringMatching(/Output of 0[^]*answered\?: string/);
        const path = "tools.notes.op_000";

        expect(yield* mcp.call("search", { query: "operation" })).toMatchObject({
          items: [{ path }],
        });
        expect(mcp.read.flatMap((page) => page.items)).toMatchObject([
          { tool: { outputSchema: { type: "object" } } },
        ]);
        expect(yield* mcp.call("describe", { paths: [path] })).toMatchObject({
          items: [{ path, signature }],
        });
        expect(
          yield* mcp.call("execute", {
            code: `return {
              found: search({ query: "operation" }).items,
              described: (await tools.search.describe({ paths: ["${path}"] })).items,
            };`,
          }),
        ).toMatchObject({
          execution: {
            ok: true,
            value: { found: [{ path, signature }], described: [{ path, signature }] },
          },
        });
      }).pipe(Effect.provide(notesStorage)),
    { runs: 2 },
  ),
});
