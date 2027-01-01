import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { words } from "../src/implementation/tool-search.ts";
import declarations from "./search-words.verifies.ts";

const Name = Schema.Literals(["Create", "Pull", "Request", "Webhook", "Größe"]);
const Abbreviation = Schema.Literals(["HTTP", "API", "ID", "X"]);
const lower = (parts: ReadonlyArray<string>) => parts.map((part) => part.toLowerCase());

tests(declarations, {
  "names-split-into-words": property(
    {
      abbreviation: Abbreviation,
      names: Schema.Array(Name).check(Schema.isMinLength(1), Schema.isMaxLength(5)),
      capitals: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 5000 })),
    },
    ({ abbreviation, names, capitals }) =>
      Effect.sync(() => {
        const expected = lower([abbreviation, ...names]);
        expect(words(`${abbreviation}${names.join("")}`)).toEqual(expected);
        expect(words(`${abbreviation}_${names.join("_")}`)).toEqual(expected);
        expect(words(`${names.join(" ")}, then ${abbreviation}.`)).toEqual([
          ...lower(names),
          "then",
          abbreviation.toLowerCase(),
        ]);
        expect(words(`v2${names.join("")} ${"A".repeat(capitals)}${names[0]}`)).toEqual([
          "v2",
          ...lower(names),
          "a".repeat(capitals),
          ...lower(names.slice(0, 1)),
        ]);
      }),
  ),
});
