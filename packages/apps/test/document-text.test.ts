import { property, tests, Violation } from "@executor-js/lab";
import { Arbitrary, Effect, Schema } from "effect";
import { documentText } from "../src/implementation/document-text.ts";
import declarations from "./document-text.verifies.ts";

const seed = 20261206;

const between = (minimum: number, maximum: number) =>
  Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum, maximum })));

const choose = <A>(items: ReadonlyArray<A>) =>
  between(0, items.length - 1).pipe(Arbitrary.map((position) => items[position] as A));

const characters = [
  "a",
  "Z",
  " ",
  "\n",
  "\\",
  '"',
  "/",
  "\u0000",
  "é",
  "µ",
  "—",
  "’",
  " ",
  "﻿",
  "￿",
  "😀",
  "🔴",
] as const;

const text = Arbitrary.array(choose(characters), { maxLength: 12 }).pipe(
  Arbitrary.map((parts) => parts.join("")),
);

const document = Arbitrary.all({
  entries: Arbitrary.array(Arbitrary.all({ key: text, value: text, shape: between(0, 2) }), {
    maxLength: 8,
  }),
  padding: choose([0, 40, 400, 4000]),
}).pipe(
  Arbitrary.map(({ entries, padding }) => ({
    padding: "p".repeat(padding),
    ...Object.fromEntries(
      entries.map(({ key, value, shape }) => [
        key,
        shape === 0 ? value : shape === 1 ? [value, key] : { [value]: key },
      ]),
    ),
  })),
);

const split = Arbitrary.array(between(1, 9), { minLength: 1, maxLength: 64 });

const collect = (bytes: Uint8Array, sizes: ReadonlyArray<number>) => {
  const decoder = new TextDecoder();
  const collected = documentText();
  let offset = 0;
  for (let step = 0; offset < bytes.length; step++) {
    const size = sizes[step % sizes.length] ?? 1;
    collected.add(decoder.decode(bytes.subarray(offset, offset + size), { stream: true }));
    offset += size;
  }
  collected.add(decoder.decode());
  return collected.text();
};

const parsed = (value: string) => {
  try {
    return JSON.stringify(JSON.parse(value));
  } catch {
    return undefined;
  }
};

const wide = (value: string) => value.length - value.replace(/[\u0080-\uffff]/g, "").length;

const encoder = new TextEncoder();

tests(declarations, {
  "json-text-ascii-and-same-value": property(
    {
      value: document,
      split,
      prefix: choose(["", "  \n", "\ufeff", "\ufeff\n ", "\u00a0", "\n\ufeff"]),
      indent: choose([0, 2]),
      yaml: choose([false, true]),
    },
    ({ value, split: sizes, prefix, indent, yaml }) =>
      Effect.gen(function* () {
        const source = yaml
          ? `${prefix}openapi: 3.0.0\ninfo:\n  title: ${JSON.stringify(JSON.stringify(value))}\n`
          : `${prefix}${JSON.stringify(value, null, indent)}`;
        const bytes = encoder.encode(source);
        const whole = new TextDecoder().decode(bytes);
        const json = whole.trimStart().startsWith("{");
        const collected = collect(bytes, sizes);
        if (collected === undefined)
          return yield* new Violation({ message: `${JSON.stringify(source)} is rejected` });
        if (collected.json !== json)
          return yield* new Violation({
            message: `${JSON.stringify(source)} is collected with json ${collected.json}, but its text says ${json}`,
          });
        const units = wide(whole);
        const escapes = json && units > 0 && units * 4 < whole.length - units;
        if (!escapes) {
          if (collected.text !== whole)
            return yield* new Violation({
              message: `${JSON.stringify(source)} is collected as ${JSON.stringify(collected.text)}, not unchanged`,
            });
          return;
        }
        if (wide(collected.text) > 0)
          return yield* new Violation({
            message: `${JSON.stringify(source)} is collected as ${JSON.stringify(collected.text)}, which is not ASCII`,
          });
        if (parsed(collected.text) !== parsed(whole))
          return yield* new Violation({
            message: `${JSON.stringify(source)} parses to ${parsed(whole)}, but its collected text ${JSON.stringify(collected.text)} parses to ${parsed(collected.text)}`,
          });
      }),
    { seed, runs: 1000 },
  ),
  "invalid-json-stays-invalid": property(
    {
      before: text,
      after: text,
      backslashes: between(0, 3),
      character: choose(["é", "—", "😀", "\ufeff"]),
      padding: between(40, 400),
      split,
    },
    ({ before, after, backslashes, character, padding, split: sizes }) =>
      Effect.gen(function* () {
        const inside = (value: string) => JSON.stringify(value).slice(1, -1);
        const source = `{"p":"${"p".repeat(padding)}","a":"${inside(before)}${"\\".repeat(backslashes * 2 + 1)}${character}${inside(after)}"}`;
        const collected = collect(encoder.encode(source), sizes);
        if (parsed(source) !== undefined)
          return yield* new Violation({ message: `${JSON.stringify(source)} is valid JSON` });
        if (collected !== undefined && collected.json && parsed(collected.text) !== undefined)
          return yield* new Violation({
            message: `${JSON.stringify(source)} is invalid JSON, but its collected text ${JSON.stringify(collected.text)} parses`,
          });
      }),
    { seed, runs: 500 },
  ),
});
