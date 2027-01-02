import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { heldByTheLibrary, heldWhileSending } from "../testing/large-replies.ts";
import { callers, replying, routes } from "../testing/reply-versions.ts";
import declarations from "./large-replies.verifies.ts";

const megabyte = 1_000_000;
const shapes = ["file", "lines", "fields", "names", "nested", "media", "broken media"] as const;
const everyRoute = Object.keys(routes) as Array<keyof typeof routes>;
const everyCaller = Object.keys(callers) as Array<keyof typeof callers>;
const mediaOf = (text: string, data: string, name = text): ReadonlyArray<Schema.Json> => [
  { type: "image", mimeType: "image/png", data },
  { type: "audio", mimeType: "audio/wav", data: `${data.slice(4)}QR==` },
  { type: "resource", resource: { uri: "file:///blob", blob: data.slice(data.length / 2) } },
  { type: "resource", resource: { uri: "file:///text", text } },
  { type: "text", text, _meta: { [name]: text, short: 1 } },
  { type: "resource_link", uri: "file:///link", name: text, icons: [{ src: text }] },
];
const nest = (value: Schema.Json, levels: number): Schema.Json =>
  levels === 0 ? value : nest([levels, { level: value }], levels - 1);

const reply = {
  word: Schema.String.check(Schema.isBetweenLength(1, 12)),
  json: Schema.Json,
  shape: Schema.Literals(shapes),
  characters: Schema.Literals([1_000, 300_000, 1_400_000]),
  route: Schema.Literals(everyRoute),
  caller: Schema.Literals(everyCaller),
};
const valueOf = ({
  word,
  json,
  shape,
  characters,
}: {
  readonly word: string;
  readonly json: Schema.Json;
  readonly shape: (typeof shapes)[number];
  readonly characters: number;
}) => {
  const long = `${word}"\\\n😀漢`.repeat(Math.ceil(characters / (word.length + 6)));
  const lines = long.match(/[^]{1,700}/gu) ?? [];
  const data = "QUJD\n".repeat(Math.ceil(characters / 5));
  const values: Record<(typeof shapes)[number], () => Schema.Json> = {
    file: () => long,
    lines: () => ({
      lines,
      json,
      image: { type: "image", mimeType: "image/png", data: "YWJj" },
    }),
    fields: () => Object.fromEntries(lines.map((line, at) => [`${word}${at}`, line])),
    names: () => ({ [`1${long}`]: json, [long]: [long, { [long]: "" }] }),
    nested: () => nest([json, long, 1, null, [], {}, lines], 200),
    media: () => ({
      value: json,
      content: mediaOf(long, data),
      _meta: { [`${long}-`]: lines, 7: long, long, short: json },
    }),
    "broken media": () => ({ value: json, content: mediaOf(long, `${data}!`) }),
  };
  return values[shape]();
};
const withoutThoseBetweenMessages = (text: string) =>
  text.replaceAll(/(?<=^|\n\n): keep-alive\n\n/gu, "");

tests(declarations, {
  "same-message-in-pieces": property(
    { ...reply, quiet: Schema.Boolean },
    ({ word, json, shape, characters, ...asked }) =>
      Effect.gen(function* () {
        const value = valueOf({ word, json, shape, characters });
        const whole = yield* (yield* replying(undefined))({ value, ...asked });
        const sent = yield* (yield* replying(0))({ value, ...asked });
        expect(sent.status).toBe(200);
        expect(whole.status).toBe(200);
        expect(/"id":1,"result":/u.test(whole.text)).toBe(true);
        expect(whole.text.split(": keep-alive\n\n").length - 1).toBe(asked.quiet ? 1 : 0);
        expect(sent.text === whole.text).toBe(true);
        expect(whole.text.includes("cannot be shown")).toBe(
          asked.caller === "by name" && shape === "broken media",
        );
      }),
    {
      runs: 40,
      regressions: Object.fromEntries(
        shapes.flatMap((shape, at) =>
          everyRoute.flatMap((route, by) =>
            (["call", "by name"] as const).map((caller, as) => [
              `large ${shape}, ${caller}, ${route}`,
              {
                word: "\ud83d",
                json: [1],
                shape,
                characters: 300_000 as const,
                route,
                caller,
                quiet: (at + by + as) % 2 === 1,
              },
            ]),
          ),
        ),
      ),
    },
  ),
  "keep-alives-between-messages": property(
    reply,
    ({ word, json, shape, characters, ...asked }) =>
      Effect.gen(function* () {
        const value = valueOf({ word, json, shape, characters });
        const input = { value, ...asked, quiet: true };
        const whole = yield* (yield* replying(undefined))(input);
        const sent = yield* (yield* replying(0))({ ...input, secondsPerPiece: 5 });
        expect(/"id":1,"result":/u.test(whole.text)).toBe(true);
        expect(
          withoutThoseBetweenMessages(sent.text) === withoutThoseBetweenMessages(whole.text),
        ).toBe(true);
      }),
    { runs: 40 },
  ),
  "never-in-memory-twice": property(
    { shape: Schema.Literals(["file", "name", "lines"]) },
    ({ shape }) =>
      Effect.gen(function* () {
        const whole = yield* heldWhileSending(shape, 29 * megabyte, "never");
        expect(whole.end).toBe("whole");
        expect(whole.sent).toBeGreaterThan(58 * megabyte);
        expect(whole.most / megabyte).toBeLessThan(50);
        expect(whole.after / megabyte).toBeLessThan(5);
      }),
    {
      runs: 1,
      regressions: { file: { shape: "file" }, name: { shape: "name" }, lines: { shape: "lines" } },
    },
  ),
  "let-go-when-nobody-reads": property(
    {},
    () =>
      Effect.gen(function* () {
        for (const native of [true, false]) {
          const content = mediaOf("a".repeat(1_400_000), "QUJD".repeat(350_000), "note");
          expect(yield* heldByTheLibrary({ value: "ok", content }, native)).toBeLessThan(3_000);
        }
        const left = yield* heldWhileSending("file", 29 * megabyte, "leaves");
        expect(left.end).toBe("left");
        expect(left.after / megabyte).toBeLessThan(5);
        for (const shape of ["file", "beside an image", "image"] as const)
          for (const stops of ["stalls", "stalls at the opening"] as const) {
            const stalled = yield* heldWhileSending(shape, 28 * megabyte, stops);
            expect((stalled.stalled ?? Infinity) / megabyte).toBeLessThan(5);
            expect(stalled.end).toBe("broken");
          }
        for (const [shape, size] of [
          ["file", 2 * megabyte],
          ["beside an image", 2 * megabyte],
          ["image", 4.5 * megabyte],
        ] as const) {
          const slow = yield* heldWhileSending(shape, size, "reads slowly");
          expect(slow.end).toBe("whole");
          expect(slow.sent).toBeGreaterThan(4 * megabyte);
        }
      }),
    { runs: 1 },
  ),
});
