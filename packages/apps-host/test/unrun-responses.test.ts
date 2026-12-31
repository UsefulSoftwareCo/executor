import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  charactersRead,
  placesNamed,
  returnsRead,
  unrunResponses,
} from "../src/node/unrun-responses.ts";
import declarations from "./unrun-responses.verifies.ts";

const Generator = Schema.Literals([
  "Effect.gen(function* () {",
  "Effect.fn(function* ({ id }) {",
  "Effect.fn(function* (show: (row: unknown) => string) {",
  'Effect.fn("rows")(function* rows(request: Request) {',
]);
const Around = Schema.Literals([
  "HERE",
  "if (a(b)) {\n    HERE\n  }",
  "if (a) { b(); } else { HERE }",
  "try { HERE } catch { b(); }",
  'switch (a) { case "}": { HERE } }',
  "const { a } = b;\n  for (const c of a) {\n    HERE\n  }",
  "const text = sql`select ${a} from {`;\n  // don't\n  HERE",
]);
const Maker = Schema.Literals(["json", "file", "fileWeb"]);
const code = (generator: string, around: string, line: string) =>
  `const one = 1;\nexport const app = HttpRouter.add("GET", "/rows", ${generator}\n  ${around.replace("HERE", () => line)}\n}));\n`;
const quiet = (files: Readonly<Record<string, string>>) =>
  expect(unrunResponses(files)).toEqual([]);

tests(declarations, {
  "a-forgotten-yield-is-named": property(
    { generator: Generator, around: Around, maker: Maker },
    ({ generator, around, maker }) =>
      Effect.sync(() => {
        const wrong = `return HttpServerResponse.${maker}(rows);`;
        const text = code(generator, around, wrong);
        const line = text.slice(0, text.indexOf(wrong)).split("\n").length;
        const said = unrunResponses({ "src/index.ts": text });
        expect(said).toHaveLength(1);
        expect(said[0]).toContain(`src/index.ts line ${line}: `);
        expect(said[0]).toContain(`return yield* HttpServerResponse.${maker}(`);

        for (const right of [
          `return yield* HttpServerResponse.${maker}(rows);`,
          "return HttpServerResponse.jsonUnsafe(rows);",
          "return HttpServerResponse.schemaJson(Rows);",
          `yield* Effect.flatMap(rows, (row) => { ${wrong} });`,
          `const answers = { rows(row) { ${wrong} } };`,
          `const answers = { rows(row: unknown): Effect.Effect<Answer> { ${wrong} } };`,
          `function answer(rows: unknown): Effect.Effect<Answer> { ${wrong} }`,
          `function answer(show: (row: unknown) => string) { ${wrong} }`,
          `const answer = (rows) => { const end = "}"; ${wrong} };`,
          `/*\n${wrong}\n*/`,
          `const sample = \`\n${wrong}\n\`;`,
          `const sample = "${wrong}";`,
        ])
          quiet({ "src/index.ts": code(generator, "HERE", right) });
        quiet({ "src/index.ts": `const answer = (rows) => { ${wrong} };` });
        quiet({
          "src/index.test.ts": text,
          "ui/main.ts": text,
          "src/mail.tsx": text,
          "a.md": text,
        });
      }),
  ),
  "many-places-stay-one-answer": property(
    {
      files: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4 })),
      places: Schema.Int.check(Schema.isBetween({ minimum: 6, maximum: 300 })),
    },
    ({ files, places }) =>
      Effect.sync(() => {
        const text = code(
          "Effect.gen(function* () {",
          "HERE",
          "return HttpServerResponse.json(rows);\n".repeat(places),
        );
        const source = Object.fromEntries(
          Array.from({ length: files }, (_, index) => [`f${index}.ts`, text]),
        );
        const said = unrunResponses(source);
        const more = Math.min(files * places, returnsRead) - placesNamed;
        expect(said).toHaveLength(1);
        expect(said[0]!.match(/f\d\.ts line \d+/gu)).toHaveLength(placesNamed);
        expect(said[0]).toContain(` and at least ${more} more: `);
        quiet({ ...source, "large.ts": "\n".repeat(charactersRead) });
      }),
  ),
});
